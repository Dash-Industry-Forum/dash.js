import DodgeDashHandlerOverride from '../../../../src/dodge/overrides/DodgeDashHandlerOverride.js';
import DashHandler from '../../../../src/dash/DashHandler.js';
import FactoryMaker from '../../../../src/core/FactoryMaker.js';
import DefenseRegistry from '../../../../src/dodge/DefenseRegistry.js';
import DodgeHandler from '../../../../src/dodge/DodgeHandler.js';
import DodgeScheduleControllerOverride from '../../../../src/dodge/overrides/DodgeScheduleControllerOverride.js';
import Debug from '../../../../src/core/Debug.js';
import EventBus from '../../../../src/core/EventBus.js';
import Events from '../../../../src/core/events/Events.js';
import MediaPlayerEvents from '../../../../src/streaming/MediaPlayerEvents.js';
import DodgeEvents from '../../../../src/dodge/events/DodgeEvents.js';
import Settings from '../../../../src/core/Settings.js';
import URLUtils from '../../../../src/streaming/utils/URLUtils.js';
import SegmentsController from '../../../../src/dash/controllers/SegmentsController.js';
import TimelineConverter from '../../../../src/dash/utils/TimelineConverter.js';
import DashConstants from '../../../../src/dash/constants/DashConstants.js';
import Constants from '../../../../src/streaming/constants/Constants.js';
import ObjectsHelper from '../../helpers/ObjectsHelper.js';
import VoHelper from '../../helpers/VOHelper.js';
import { createDodgeContext, releaseDodgeContexts } from '../../helpers/DodgeContexts.js';
import { setDodgeSettings } from '../../../../src/dodge/utils/PlayerServices.js';
import ThumbnailTracks from '../../../../src/streaming/thumbnail/ThumbnailTracks.js';
import AdapterMock from '../../mocks/AdapterMock.js';
import { mediaPlayerMock, streamControllerMock } from '../../helpers/DodgePlayerMocks.js';

import sinon from 'sinon';
import { expect } from 'chai';

function makeManifest() {
    return {
        start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
        streams: [{
            label: 'rep0',
            init: [{ range: '0-855' }, { range: '856-1711', buffer: true }],
            data: [
                { index: 0, buffer: false }, // cycle 0, non-padding
                { index: 1, buffer: true }, // cycle 1, last non-padding, maxNoPad = 1
                { index: 2, padding: true }, // cycle 2, trailing padding
            ]
        }]
    };
}

// The DodgeHandler methods the override calls, each answering as no handler would: a test names the ones it
// watches or needs to answer otherwise.
function dodgeHandlerMock(methods) {
    return Object.assign({
        dropQueued() {},
        getPlayheadClock: () => null,
        recordStall() {},
        getLastCompletedCycle: () => -1,
        getLowestQueuedIndex: () => Infinity
    }, methods);
}

function makeRepresentation() {
    return {
        id: 'rep0',
        index: 0,
        bandwidth: 1000000,
        initialization: 'https://example.com/init.m4s',
        segmentInfoType: 'SegmentTemplate',
        segmentDuration: 4,
        timescale: 1,
        range: null,
        path: '',
        mediaInfo: { type: 'video', streamInfo: { id: 'stream-1' } },
        adaptation: {
            index: 0,
            period: { index: 0, start: 0, duration: 100 }
        }
    };
}

function makeSegment(rep, index) {
    return makeTemplateSegment(rep, index, 'https://example.com/seg.m4s');
}

// dash.js expands the media template inside the segment getters and keeps the
// raw template in `mediaUrl` (SegmentsUtils._addTimeBasedInformation). Stubs
// must carry both fields the same way or they exercise a shape the runtime
// no longer produces.
function makeTemplateSegment(rep, index, template) {
    return {
        index,
        media: expandTemplate(template, rep, index),
        mediaUrl: template,
        presentationStartTime: index * 4,
        duration: 4,
        representation: rep,
        replacementNumber: index,
        replacementTime: 0,
        mediaRange: null,
        availabilityStartTime: 0,
        availabilityEndTime: Infinity,
        wallStartTime: 0,
        mediaStartTime: 0
    };
}

function expandTemplate(template, rep, index) {
    return template
        .split('$Number$').join(index)
        .split('$RepresentationID$').join(rep.id)
        .split('$Bandwidth$').join(rep.bandwidth);
}

// ************************************************************************
// TESTS
// ************************************************************************

describe('DodgeDashHandlerOverride', function () {
    const objectsHelper = new ObjectsHelper();

    let context, defenseController, override, mockParent, segmentsController, adapter, rep, eventBus;

    beforeEach(function () {
        context = createDodgeContext();
        eventBus = EventBus(context).getInstance();
        defenseController = DefenseRegistry(context).getInstance();
        defenseController.reset();

        rep = makeRepresentation();

        mockParent = {
            getInitRequest: sinon.stub().returns({ parentInit: true }),
            getNextSegmentRequest: sinon.stub().returns({ parentNext: true }),
            getNextSegmentRequestIdempotent: sinon.stub().returns({ idempotent: true }),
            getSegmentRequestForTime: sinon.stub().returns({ parentForTime: true }),
            isLastSegmentRequested: sinon.stub().returns(false),
            reset: sinon.stub(),
            initialize: sinon.stub(),
            getStreamInfo: sinon.stub().returns({ manifestInfo: { isDynamic: false } }),
            getType: sinon.stub().returns('video'),
            getStreamId: sinon.stub().returns('stream-1'),
        };

        segmentsController = {
            getSegmentByIndex: sinon.stub().callsFake((r, idx) => makeSegment(r, idx)),
            getSegmentByTime: sinon.stub().returns(null),
        };

        adapter = {
            getVoRepresentations: sinon.stub().returns([]),
        };

        override = buildOverride(Settings(context).getInstance());
    });

    afterEach(function () {
        releaseDodgeContexts();
    });

    // FactoryMaker.merge puts an override method on the merged DashHandler only where
    // DashHandler has a method of that name (an override replaces, it never adds), so a
    // method the override answers without a stub in src/dash/DashHandler.js is dropped on
    // a real player while every test of the override alone still passes.
    it('every method it answers is one DashHandler has, so FactoryMaker merges each', function () {
        const vanilla = DashHandler(createDodgeContext()).create({
            eventBus, events: Events, debug: Debug(context).getInstance(), urlUtils: URLUtils(context).getInstance(),
            type: 'video', streamInfo: { id: 'id' }
        });
        const dropped = Object.keys(override).filter((name) => typeof override[name] === 'function' &&
            typeof vanilla[name] !== 'function');
        expect(dropped).to.deep.equal([]);
    });

    // The override must read the Settings it is handed rather than resolve one
    // itself. See the settings-source describe below for why.
    function buildOverride(settings) {
        return DodgeDashHandlerOverride.call(
            { context, parent: mockParent, factory: {} },
            {
                adapter,
                eventBus,
                events: Events,
                debug: Debug(context).getInstance(),
                urlUtils: URLUtils(context).getInstance(),
                segmentsController,
                baseURLController: objectsHelper.getDummyBaseURLController(),
                timelineConverter: objectsHelper.getDummyTimelineConverter(),
                playbackController: {
                    getTimeSinceStreamEnd: sinon.stub().returns(0),
                    getStreamEndTime: sinon.stub().returns(100),
                    getTime: sinon.stub().returns(0),
                },
                settings,
            }
        );
    }

    // dash.js drops a DashHandler at its reset (StreamProcessor.reset): one left listening on the player's event bus
    // answers every later response and replacement, a page that plays one video after another collecting them.
    it('stops listening to the event bus at its reset', function () {
        const on = sinon.spy(eventBus, 'on');
        const off = sinon.spy(eventBus, 'off');
        try {
            const own = buildOverride(Settings(context).getInstance());
            const registered = on.getCalls().map((c) => [c.args[0], c.args[1]]);
            expect(registered.length).to.be.above(0);
            own.reset();
            registered.forEach(([type, handler]) => {
                expect(off.calledWith(type, handler), type).to.be.true; // jshint ignore:line
            });
        } finally {
            on.restore();
            off.restore();
        }
    });

    // Settings source

    // Dodge ships as its own webpack bundle with no externals, so it carries a
    // private copy of FactoryMaker. A Settings(context).getInstance() call made
    // from inside that bundle looks up a registry the player never wrote to and
    // gets a fresh instance holding nothing but defaults, which is how every
    // dodge.* setting a deployer configures came to be ignored here. A unit test
    // cannot reproduce that, because the unit bundle has one FactoryMaker and
    // both lookups return the same object. What it can pin is the mechanism: the
    // override must honor the Settings it is handed. A foreign instance stands
    // in for the player's.
    describe('reads the Settings it is given, not one it resolves itself', function () {
        let playerSettings, foreignSettings, foreignOverride;

        beforeEach(function () {
            playerSettings = Settings(context).getInstance();
            // A separate context yields an independent Settings instance, which
            // is exactly the situation the separate bundle creates.
            foreignSettings = Settings(createDodgeContext()).getInstance();
        });

        afterEach(function () {
            playerSettings.reset();
            foreignSettings.reset();
        });

        it('honors strictMode from the given Settings', function () {
            playerSettings.update({ dodge: { strictMode: 'representation' } });
            foreignSettings.update({ dodge: { strictMode: false } });
            defenseController.addExtendedManifest(makeManifest());
            foreignOverride = buildOverride(foreignSettings);
            foreignOverride.updateDefendedStreamInfo({ ...rep, id: 'unknown_rep' });

            // strictMode false lets an undefended representation through to the
            // parent. Reading the other instance would block it instead.
            const result = foreignOverride.getInitRequest({}, { ...rep, id: 'unknown_rep' });

            expect(mockParent.getInitRequest.calledOnce).to.be.true; // jshint ignore:line
            expect(result).to.deep.equal({ parentInit: true });
        });

        it('honors queryParam from the given Settings', function () {
            playerSettings.update({ dodge: { queryParam: 'padding' } });
            foreignSettings.update({ dodge: { queryParam: 'zzprobe' } });
            defenseController.addExtendedManifest(makeManifest());
            foreignOverride = buildOverride(foreignSettings);
            foreignOverride.updateDefendedStreamInfo(rep);

            const request = foreignOverride.getInitRequest({}, rep);

            expect(request).to.exist; // jshint ignore:line
            expect(Object.keys(request.queryParams)).to.include('zzprobe');
            expect(Object.keys(request.queryParams)).to.not.include('padding');
        });
    });

    // Fallback with no extended manifest

    describe('Fallback with no extended manifest', function () {

        it('getInitRequest() with null representation, delegates to parent', function () {
            override.getInitRequest(null, null);
            expect(mockParent.getInitRequest.calledOnce).to.be.true; // jshint ignore:line
        });

        it('getInitRequest() with representation but no defended stream info, calls parent and returns its result', function () {
            const result = override.getInitRequest({}, rep);
            expect(mockParent.getInitRequest.calledOnce).to.be.true; // jshint ignore:line
            expect(result).to.deep.equal({ parentInit: true });
        });

        it('getNextSegmentRequest() with no defended stream info, calls parent and returns its result', function () {
            const result = override.getNextSegmentRequest({}, rep);
            expect(mockParent.getNextSegmentRequest.calledOnce).to.be.true; // jshint ignore:line
            expect(result).to.deep.equal({ parentNext: true });
        });

        it('getSegmentRequestForTime() with no defended stream info, calls parent and returns its result', function () {
            const result = override.getSegmentRequestForTime({}, rep, 5);
            expect(mockParent.getSegmentRequestForTime.calledOnce).to.be.true; // jshint ignore:line
            expect(result).to.deep.equal({ parentForTime: true });
        });

        it('isLastSegmentRequested() with no defended stream info, calls parent and returns its result', function () {
            const result = override.isLastSegmentRequested(rep, NaN);
            expect(mockParent.isLastSegmentRequested.calledOnce).to.be.true; // jshint ignore:line
            expect(result).to.be.false; // jshint ignore:line
        });

        it('getIsTrailing() with no defended stream info, returns false', function () {
            expect(override.getIsTrailing()).to.be.false; // jshint ignore:line
        });

        it('hasUnrequestedCycles() with no defended stream info, returns false', function () {
            expect(override.hasUnrequestedCycles()).to.be.false; // jshint ignore:line
        });

        it('getDefendedPlanDurationInSeconds() with no defended stream info, returns NaN', function () {
            expect(override.getDefendedPlanDurationInSeconds(rep)).to.be.NaN; // jshint ignore:line
        });

        // dash.js's own getNextSegmentRequest keeps the last segment it requested, and StreamProcessor reads it back
        // through these three: the index tells BufferController which append completes buffering, and a request the
        // abandon rule cancelled is requested again from the segment. An undefended stream's segments are dash.js's.
        describe('the segment an undefended stream requested last is dash.js\'s', function () {
            const parentSegment = { index: 7, presentationStartTime: 28 };

            beforeEach(function () {
                mockParent.getCurrentIndex = sinon.stub().returns(7);
                mockParent.getLastSegment = sinon.stub().returns(parentSegment);
                mockParent.repeatSegmentRequest = sinon.stub().returns({ parentRepeat: true });
                override = buildOverride(Settings(context).getInstance());
                override.getNextSegmentRequest({}, rep);
            });

            it('getCurrentIndex() calls the parent and returns its index', function () {
                expect(override.getCurrentIndex()).to.equal(7);
                expect(mockParent.getCurrentIndex.calledOnce).to.be.true; // jshint ignore:line
            });

            it('getLastSegment() calls the parent and returns its segment', function () {
                expect(override.getLastSegment()).to.equal(parentSegment);
            });

            it('repeatSegmentRequest() calls the parent and returns its request', function () {
                const mediaInfo = {};
                expect(override.repeatSegmentRequest(mediaInfo, rep)).to.deep.equal({ parentRepeat: true });
                expect(mockParent.repeatSegmentRequest.calledOnceWith(mediaInfo, rep)).to.be.true; // jshint ignore:line
            });
        });

        // As a player has it: FactoryMaker puts the override's methods on dash.js's DashHandler, so a method that
        // reached dash.js's through the merged instance would call itself.
        describe('through dash.js\'s DashHandler with the override merged in', function () {
            let mergedContext, handler;

            beforeEach(function () {
                mergedContext = createDodgeContext();
                FactoryMaker.extend('DashHandler', DodgeDashHandlerOverride, true, mergedContext);
                segmentsController.initialize = sinon.stub();
                handler = DashHandler(mergedContext).create({
                    eventBus: EventBus(mergedContext).getInstance(),
                    events: Events,
                    debug: Debug(mergedContext).getInstance(),
                    urlUtils: URLUtils(mergedContext).getInstance(),
                    type: 'video',
                    streamInfo: { id: 'stream-1' },
                    adapter,
                    segmentsController,
                    baseURLController: objectsHelper.getDummyBaseURLController(),
                    timelineConverter: objectsHelper.getDummyTimelineConverter(),
                    playbackController: {
                        getTimeSinceStreamEnd: sinon.stub().returns(0),
                        getStreamEndTime: sinon.stub().returns(100),
                        getTime: sinon.stub().returns(0),
                    },
                    settings: Settings(mergedContext).getInstance()
                });
                handler.initialize(false);
                handler.getNextSegmentRequest({}, rep);
                handler.getNextSegmentRequest({}, rep);
            });

            it('getCurrentIndex() is the index of the segment dash.js requested last', function () {
                expect(handler.getCurrentIndex()).to.equal(1);
            });

            it('getLastSegment() is that segment', function () {
                expect(handler.getLastSegment().index).to.equal(1);
            });

            it('repeatSegmentRequest() requests that segment again', function () {
                expect(handler.repeatSegmentRequest({}, rep).index).to.equal(1);
            });
        });
    });

    // dash.js gives the DashHandler it creates for thumbnails (ThumbnailTracks) no settings: the override reads the
    // player's Settings there, the instance DodgeHandler registers for the context. Where strict mode decides, the
    // context's own Settings say the opposite, so reading that instance would fail the test.
    describe('a DashHandler dash.js creates without settings, for thumbnails', function () {
        const thumbnailRepresentation = {
            id: 'thumbs',
            segmentInfoType: 'SegmentTemplate',
            bandwidth: 2000,
            width: 3200,
            height: 180,
            startNumber: 1,
            adaptation: {
                index: 0,
                period: {
                    index: 0, start: 0, duration: 300, mpd: { manifest: { Period: [{ AdaptationSet: [{
                        Representation: [{ SegmentTemplate: { media: 'http://media/$RepresentationID$/$Number$.jpg' } }]
                    }] }] } }
                }
            },
            index: 0,
            segmentDuration: 100,
            timescale: 1,
            media: 'http://media/$RepresentationID$/$Number$.jpg',
            essentialProperties: [{ schemeIdUri: 'http://dashif.org/guidelines/thumbnail_tile', value: '10x1' }],
            mediaInfo: { type: 'image' }
        };
        let mergedContext, playerSettings, contextSettings, thumbnailTracks, dashjsRequest;

        function createThumbnailTracks(trackContext) {
            const thumbnailAdapter = new AdapterMock();
            thumbnailAdapter.setRepresentation(thumbnailRepresentation);
            const tracks = ThumbnailTracks(trackContext).create({
                streamInfo: { id: 'stream-1' },
                adapter: thumbnailAdapter,
                baseURLController: objectsHelper.getDummyBaseURLController(),
                timelineConverter: Object.assign(objectsHelper.getDummyTimelineConverter(), {
                    calcPeriodRelativeTimeFromMpdRelativeTime: (representation, time) => time,
                    calcMediaTimeFromPresentationTime: (time) => time
                }),
                debug: Debug(trackContext).getInstance(),
                eventBus: EventBus(trackContext).getInstance(),
                events: Events,
                dashConstants: DashConstants
            });
            tracks.addTracks();
            tracks.setTrackByIndex(0);
            return tracks;
        }

        beforeEach(function () {
            const dashjsTracks = createThumbnailTracks(createDodgeContext());
            dashjsRequest = dashjsTracks.getThumbnailRequestForTime(150);
            dashjsTracks.reset();

            mergedContext = createDodgeContext();
            FactoryMaker.extend('DashHandler', DodgeDashHandlerOverride, true, mergedContext);
            playerSettings = Settings(createDodgeContext()).getInstance();
            contextSettings = Settings(mergedContext).getInstance();
            setDodgeSettings(mergedContext, playerSettings);
            thumbnailTracks = createThumbnailTracks(mergedContext);
        });

        afterEach(function () {
            thumbnailTracks.reset();
            playerSettings.reset();
            contextSettings.reset();
        });

        it('a source with no extended manifest gets dash.js\'s thumbnail request', function () {
            const request = thumbnailTracks.getThumbnailRequestForTime(150);

            expect(dashjsRequest.url).to.equal('http://media/thumbs/2.jpg');
            expect(request.url).to.equal(dashjsRequest.url);
            expect(request.index).to.equal(dashjsRequest.index);
        });

        it('while an extended manifest is in force, strict mode off in the player\'s Settings lets the request through', function () {
            playerSettings.update({ dodge: { strictMode: false } });
            DefenseRegistry(mergedContext).getInstance().addExtendedManifest(makeManifest());

            const request = thumbnailTracks.getThumbnailRequestForTime(150);

            expect(request.url).to.equal(dashjsRequest.url);
            expect(request.index).to.equal(dashjsRequest.index);
        });

        it('while an extended manifest is in force, representation in the player\'s Settings refuses the request', function () {
            playerSettings.update({ dodge: { strictMode: 'representation' } });
            contextSettings.update({ dodge: { strictMode: false } });
            DefenseRegistry(mergedContext).getInstance().addExtendedManifest(makeManifest());

            expect(thumbnailTracks.getThumbnailRequestForTime(150)).to.be.null; // jshint ignore:line
        });
    });

    // Progressive manifests

    describe('Progressive manifests', function () {

        function addProgressive(data) {
            defenseController.addExtendedManifest({
                start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
                streams: [{ label: 'rep0', progressive: true, init: [{ range: '0-855', buffer: true }], data }]
            });
            override.updateDefendedStreamInfo(rep);
        }

        it('getNextSegmentRequest stalls (returns null, no parent call) when running off the end while progressive', function () {
            addProgressive([{ index: 0, buffer: true }]);
            const first = override.getNextSegmentRequest({}, rep); // cycle 0
            expect(first).to.exist; // jshint ignore:line
            const second = override.getNextSegmentRequest({}, rep); // off end, progressive -> stall
            expect(second).to.be.null; // jshint ignore:line
            expect(mockParent.getNextSegmentRequest.called).to.be.false; // jshint ignore:line
        });

        // A progressive stream's end is settled by finalizeStream, which the
        // isLastSegmentRequested guard already waits for.
        it('hasUnrequestedCycles() is false while progressive, with cycles left in the generated data', function () {
            addProgressive([{ index: 0, buffer: true }, { index: 1, buffer: true }]);
            expect(override.hasUnrequestedCycles()).to.be.false; // jshint ignore:line
        });

        it('isLastSegmentRequested returns false while progressive, even at the last generated cycle', function () {
            addProgressive([{ index: 0, buffer: true }]);
            override.getNextSegmentRequest({}, rep); // consume the only cycle
            expect(override.isLastSegmentRequested(rep, NaN)).to.be.false; // jshint ignore:line
        });

        it('getNextSegmentRequest with empty progressive data stalls instead of finishing', function () {
            addProgressive([]);
            expect(override.getNextSegmentRequest({}, rep)).to.be.null; // jshint ignore:line
            // not finished: a later append can still serve cycles
            expect(override.isLastSegmentRequested(rep, NaN)).to.be.false; // jshint ignore:line
        });

        it('appended cycles become available to getNextSegmentRequest via the stream reference', function () {
            addProgressive([{ index: 0, buffer: true }]);
            override.getNextSegmentRequest({}, rep); // cycle 0
            override.getNextSegmentRequest({}, rep); // stall (off end)
            defenseController.appendDataCycles('rep0', 0, [{ index: 1, buffer: true }]);
            const next = override.getNextSegmentRequest({}, rep); // now cycle 1 exists
            expect(next).to.exist; // jshint ignore:line
            expect(next.index).to.equal(1);
        });

        // Its length is not known when playback starts, so the long-form buffer target never applies to it
        // (POL-8), and it does not start applying at the finalize.
        it('getDefendedPlanDurationInSeconds() is NaN while progressive and after finalizeStream', function () {
            addProgressive([{ index: 0, buffer: true }]);
            expect(override.getDefendedPlanDurationInSeconds(rep)).to.be.NaN; // jshint ignore:line
            defenseController.finalizeStream('rep0', 0, [{ index: 0, padding: true, buffer: true }]);
            override.updateDefendedStreamInfo(rep);
            expect(override.getDefendedPlanDurationInSeconds(rep)).to.be.NaN; // jshint ignore:line
        });

        it('after finalizeStream, getNextSegmentRequest finishes when running off the end', function () {
            addProgressive([{ index: 0, buffer: true }]);
            override.getNextSegmentRequest({}, rep); // cycle 0
            defenseController.finalizeStream('rep0', 0); // no trailing padding
            const off = override.getNextSegmentRequest({}, rep); // off end, not progressive -> finish
            expect(off).to.be.null; // jshint ignore:line
            expect(override.isLastSegmentRequested(rep, NaN)).to.be.true; // jshint ignore:line
        });

        it('after finalizeStream with trailing padding, the padding cycles are downloaded then the stream finishes', function () {
            addProgressive([{ index: 0, buffer: true }]);
            override.getNextSegmentRequest({}, rep); // cycle 0
            defenseController.finalizeStream('rep0', 0, [{ index: 1, padding: true }]);
            const pad = override.getNextSegmentRequest({}, rep); // trailing padding cycle
            expect(pad).to.exist; // jshint ignore:line
            expect(pad.padding).to.be.true; // jshint ignore:line
            const off = override.getNextSegmentRequest({}, rep); // off end -> finish
            expect(off).to.be.null; // jshint ignore:line
            expect(override.isLastSegmentRequested(rep, NaN)).to.be.true; // jshint ignore:line
        });

        // A batch that ends in padding is an ordinary shape: fetch the pieces,
        // then a padding cycle that also carries the flush. Until finalizeStream
        // runs, maxNoPad and data.length describe only what has been generated,
        // so neither can say where the content ends.
        describe('a batch ending in padding is not the trailing phase', function () {

            it('a padding cycle at the end of the generated data does not set trail', function () {
                addProgressive([
                    { index: 0 },
                    { index: 1 },
                    { index: 2, padding: true, buffer: true }
                ]);
                override.getNextSegmentRequest({}, rep); // cycle 0
                override.getNextSegmentRequest({}, rep); // cycle 1
                const pad = override.getNextSegmentRequest({}, rep); // cycle 2, padding

                expect(pad.padding).to.be.true; // jshint ignore:line
                expect(pad.trail).to.be.false; // jshint ignore:line
            });

            it('getIsTrailing() is false at the end of the generated data', function () {
                addProgressive([
                    { index: 0 },
                    { index: 1 },
                    { index: 2, padding: true, buffer: true }
                ]);
                override.getNextSegmentRequest({}, rep); // cycle 0
                override.getNextSegmentRequest({}, rep); // cycle 1

                expect(override.getIsTrailing()).to.be.false; // jshint ignore:line

                override.getNextSegmentRequest({}, rep); // cycle 2, padding
                expect(override.getIsTrailing()).to.be.false; // jshint ignore:line
            });

            it('an appended batch that ends in padding still does not set trail', function () {
                addProgressive([{ index: 0, buffer: true }]);
                override.getNextSegmentRequest({}, rep); // cycle 0
                defenseController.appendDataCycles('rep0', 0, [
                    { index: 1 },
                    { index: 2, padding: true, buffer: true }
                ]);
                override.getNextSegmentRequest({}, rep); // cycle 1
                const pad = override.getNextSegmentRequest({}, rep); // cycle 2, padding

                expect(pad.trail).to.be.false; // jshint ignore:line
                expect(override.getIsTrailing()).to.be.false; // jshint ignore:line
            });

            it('finalizeStream turns the trailing phase back on', function () {
                addProgressive([{ index: 0, buffer: true }]);
                override.getNextSegmentRequest({}, rep); // cycle 0
                defenseController.finalizeStream('rep0', 0, [
                    { index: 1, padding: true },
                    { index: 2, padding: true }
                ]);
                const pad = override.getNextSegmentRequest({}, rep); // cycle 1, padding

                expect(pad.trail).to.be.true; // jshint ignore:line
                expect(override.getIsTrailing()).to.be.true; // jshint ignore:line
            });

            // finalizeStream appends padding only, so it cannot move maxNoPad.
            // What moves is the progressive flag, which is what decides whether
            // the padding already sitting at the end of the data is trailing.
            it('padding left over from a batch becomes trailing once the stream is finalized', function () {
                addProgressive([{ index: 0, buffer: true }]);
                defenseController.appendDataCycles('rep0', 0, [
                    { index: 1 },
                    { index: 1, padding: true, buffer: true }
                ]);
                override.getNextSegmentRequest({}, rep); // cycle 0
                override.getNextSegmentRequest({}, rep); // cycle 1

                const before = defenseController.getDefendedStreamInfo('rep0', 0).maxNoPad;
                defenseController.finalizeStream('rep0', 0); // no further padding
                const after = defenseController.getDefendedStreamInfo('rep0', 0).maxNoPad;

                expect(after).to.equal(before);

                const pad = override.getNextSegmentRequest({}, rep); // cycle 2, padding
                expect(pad.trail).to.be.true; // jshint ignore:line
            });

            it('padding already fetched before finalizeStream keeps trail false', function () {
                addProgressive([{ index: 0, buffer: true }]);
                defenseController.appendDataCycles('rep0', 0, [
                    { index: 1 },
                    { index: 1, padding: true, buffer: true }
                ]);
                override.getNextSegmentRequest({}, rep); // cycle 0
                override.getNextSegmentRequest({}, rep); // cycle 1
                const pad = override.getNextSegmentRequest({}, rep); // cycle 2, while progressive
                expect(pad.trail).to.be.false; // jshint ignore:line

                defenseController.finalizeStream('rep0', 0);

                // Nothing is left to fetch, so the stream finishes rather than
                // re-entering the trailing phase for a cycle already consumed.
                expect(override.getIsTrailing()).to.be.false; // jshint ignore:line
                expect(override.getNextSegmentRequest({}, rep)).to.be.null; // jshint ignore:line
                expect(override.isLastSegmentRequested(rep, NaN)).to.be.true; // jshint ignore:line
            });

            it('a seek onto the last generated content cycle does not enter the trailing phase', function () {
                addProgressive([
                    { index: 0 },
                    { index: 1, padding: true, buffer: true }
                ]);
                segmentsController.getSegmentByTime.returns(makeSegment(rep, 0));

                const request = override.getSegmentRequestForTime({}, rep, 0);

                expect(request).to.exist; // jshint ignore:line
                expect(override.getIsTrailing()).to.be.false; // jshint ignore:line
            });
        });
    });

    // Defended behavior with extended manifest

    describe('Defended behavior with extended manifest', function () {

        beforeEach(function () {
            defenseController.addExtendedManifest(makeManifest());
            override.updateDefendedStreamInfo(rep);
        });

        it('updateDefendedStreamInfo() returns true when stream is found', function () {
            // Re-add a fresh manifest and re-query to get a clean true result
            defenseController.addExtendedManifest(makeManifest());
            expect(override.updateDefendedStreamInfo(rep)).to.be.true; // jshint ignore:line
        });

        it('getInitRequest() does not call parent, returns a request object', function () {
            const request = override.getInitRequest({}, rep);
            expect(mockParent.getInitRequest.called).to.be.false; // jshint ignore:line
            expect(request).to.exist; // jshint ignore:line
            expect(request.url).to.exist; // jshint ignore:line
        });

        it('getInitRequest() sets full = false and buffer = false when more init cycles remain', function () {
            const request = override.getInitRequest({}, rep); // init[0], init[1] still remains
            expect(request.full).to.be.false; // jshint ignore:line
            expect(request.buffer).to.be.false; // jshint ignore:line
        });

        it('getInitRequest() sets full = true and buffer = true on the last init cycle', function () {
            override.getInitRequest({}, rep); // init[0]
            const request = override.getInitRequest({}, rep); // init[1], last
            expect(request.full).to.be.true; // jshint ignore:line
            expect(request.buffer).to.be.true; // jshint ignore:line
        });

        it('getNextSegmentRequest() does not call parent, returns a request for cycle 0 segment', function () {
            const request = override.getNextSegmentRequest({}, rep);
            expect(mockParent.getNextSegmentRequest.called).to.be.false; // jshint ignore:line
            expect(request).to.exist; // jshint ignore:line
            expect(request.index).to.equal(0);
        });

        it('getNextSegmentRequest() stalls without advancing the cycle when URL resolution fails', function () {
            // Force _setRequestUrlWithCacheBuster to fail: a relative segment media
            // with no absolute BaseURL resolves to a relative URL, so the
            // builder returns undefined. The override must stall.
            segmentsController.getSegmentByIndex.callsFake((r, idx) => {
                const seg = makeSegment(r, idx);
                seg.media = 'seg-relative.m4s';
                return seg;
            });
            expect(override.getNextSegmentRequest({}, rep)).to.be.null; // jshint ignore:line

            // Recover: the next call must re-serve cycle 0 (index 0), proving
            // the failed attempt did not advance lastCycleIndex past it.
            segmentsController.getSegmentByIndex.callsFake((r, idx) => makeSegment(r, idx));
            const retry = override.getNextSegmentRequest({}, rep);
            expect(retry).to.exist; // jshint ignore:line
            expect(retry.index).to.equal(0);
        });

        it('getInitRequest() stalls without advancing the init cycle when URL resolution fails', function () {
            // Relative initialization URL with no absolute BaseURL -> no request.
            rep.initialization = 'init-relative.m4s';
            expect(override.getInitRequest({}, rep)).to.be.null; // jshint ignore:line

            // Recover: the next call must re-serve init[0] (full=false), proving
            // the failed attempt did not advance lastInitIndex to init[1]
            // (which would be the last cycle, full=true).
            rep.initialization = 'https://example.com/init.m4s';
            const retry = override.getInitRequest({}, rep);
            expect(retry).to.exist; // jshint ignore:line
            expect(retry.full).to.be.false; // jshint ignore:line
            expect(retry.buffer).to.be.false; // jshint ignore:line
        });

        it('getSegmentRequestForTime() stalls without advancing the cycle when URL resolution fails', function () {
            // A seek resumes through the cycle path, which looks segments up by index.
            segmentsController.getSegmentByTime.callsFake((r, time) => makeSegment(r, Math.floor(time / 4)));
            segmentsController.getSegmentByIndex.callsFake((r, idx) => {
                const seg = makeSegment(r, idx);
                seg.media = 'seg-relative.m4s';
                return seg;
            });
            expect(override.getSegmentRequestForTime({}, rep, 0)).to.be.null; // jshint ignore:line

            // Recover: re-serve the same cycle (index 0).
            segmentsController.getSegmentByIndex.callsFake((r, idx) => makeSegment(r, idx));
            const retry = override.getSegmentRequestForTime({}, rep, 0);
            expect(retry).to.exist; // jshint ignore:line
            expect(retry.index).to.equal(0);
        });

        it('getNextSegmentRequest() at a cycle without buffer, sets buffer = false on the request', function () {
            const request = override.getNextSegmentRequest({}, rep); // cycle 0 { index: 0, buffer: false }
            expect(request.buffer).to.be.false; // jshint ignore:line
            expect(request.padding).to.be.false; // jshint ignore:line
        });

        it('getNextSegmentRequest() at a cycle with buffer flag, sets buffer = true on the request', function () {
            override.getNextSegmentRequest({}, rep); // cycle 0
            const request = override.getNextSegmentRequest({}, rep); // cycle 1 { index: 1, buffer: true }
            expect(request.buffer).to.be.true; // jshint ignore:line
            expect(request.padding).to.be.false; // jshint ignore:line
        });

        it('getNextSegmentRequest() at a cycle with padding flag, sets padding = true on the request', function () {
            override.getNextSegmentRequest({}, rep); // cycle 0
            override.getNextSegmentRequest({}, rep); // cycle 1
            const request = override.getNextSegmentRequest({}, rep); // cycle 2 { index: 2, padding: true }
            expect(request.buffer).to.be.false; // jshint ignore:line
            expect(request.padding).to.be.true; // jshint ignore:line
        });

        it('getNextSegmentRequest() at a trailing padding cycle sets trail = true', function () {
            // maxNoPad = 1; cycle 2 is at index 2 > maxNoPad=1, so trail must be true
            override.getNextSegmentRequest({}, rep); // cycle 0
            override.getNextSegmentRequest({}, rep); // cycle 1
            const request = override.getNextSegmentRequest({}, rep); // cycle 2 (padding, trailing)
            expect(request.trail).to.be.true; // jshint ignore:line
        });

        it('getSegmentRequestForTime() in non-trailing state returns cycle request', function () {
            segmentsController.getSegmentByTime.callsFake((r, time) => makeSegment(r, Math.floor(time / 4)));
            // time = 4 is segment 1, released by the same buffer directive as segment 0
            // (cycle 1), so the seek starts that burst over: segment 0 as
            // padding, then segment 1.
            const request = override.getSegmentRequestForTime({}, rep, 4);
            expect(mockParent.getSegmentRequestForTime.called).to.be.false; // jshint ignore:line
            expect(request).to.exist; // jshint ignore:line
            expect([request.index, request.padding]).to.deep.equal([0, true]);
            const next = override.getNextSegmentRequest({}, rep);
            expect([next.index, next.padding]).to.deep.equal([1, false]);
        });

        it('getSegmentRequestForTime() returns null when no segment exists for the requested time', function () {
            segmentsController.getSegmentByTime.returns(null);
            const request = override.getSegmentRequestForTime({}, rep, 999);
            expect(mockParent.getSegmentRequestForTime.called).to.be.false; // jshint ignore:line
            expect(request).to.be.null; // jshint ignore:line
        });

        it('getIsTrailing() returns false before any cycles are consumed', function () {
            // lastCycleIndex = -1, maxNoPad = 1, -1 >= 1 is false
            expect(override.getIsTrailing()).to.be.false; // jshint ignore:line
        });

        it('getIsTrailing() returns true when lastCycleIndex == maxNoPad and trailing cycles remain', function () {
            // maxNoPad = 1, data.length - 1 = 2
            // After cycle 0: lastCycleIndex = 0, 0 >= 1 = false
            // After cycle 1: lastCycleIndex = 1, 1 >= 1 && 1 < 2 = true
            override.getNextSegmentRequest({}, rep); // cycle 0
            override.getNextSegmentRequest({}, rep); // cycle 1
            expect(override.getIsTrailing()).to.be.true; // jshint ignore:line
        });

        it('hasUnrequestedCycles() is true until the last cycle, trailing padding included, is requested', function () {
            expect(override.hasUnrequestedCycles()).to.be.true; // jshint ignore:line
            override.getNextSegmentRequest({}, rep); // cycle 0
            override.getNextSegmentRequest({}, rep); // cycle 1, last content cycle
            expect(override.hasUnrequestedCycles()).to.be.true; // jshint ignore:line
            override.getNextSegmentRequest({}, rep); // cycle 2, trailing padding
            expect(override.hasUnrequestedCycles()).to.be.false; // jshint ignore:line
        });

        it('isLastSegmentRequested() returns false when cycles remain', function () {
            override.getNextSegmentRequest({}, rep);
            // lastCycleIndex(0) < data.length - 1 (2)
            expect(override.isLastSegmentRequested(rep, NaN)).to.be.false; // jshint ignore:line
        });

        it('isLastSegmentRequested() returns true when lastCycleIndex reaches the last cycle', function () {
            override.getNextSegmentRequest({}, rep); // cycle 0
            override.getNextSegmentRequest({}, rep); // cycle 1
            override.getNextSegmentRequest({}, rep); // cycle 2, lastCycleIndex = 2 = data.length-1
            expect(override.isLastSegmentRequested(rep, NaN)).to.be.true; // jshint ignore:line
        });

        it('reset() clears state; with strictMode = false, subsequent getInitRequest() falls back to parent', function () {
            // Explicitly disable strict mode so fallback behavior is exercised.
            // (With the default strictMode='representation' and a loaded manifest, the
            // override would block instead of falling back.)
            const settings = Settings(context).getInstance();
            settings.update({ dodge: { strictMode: false } });

            override.reset();
            expect(mockParent.reset.calledOnce).to.be.true; // jshint ignore:line
            // defendedStreamInfo = null after reset, delegates to parent
            override.getInitRequest({}, rep);
            expect(mockParent.getInitRequest.calledOnce).to.be.true; // jshint ignore:line

            settings.update({ dodge: { strictMode: 'representation' } });
        });

        it('updateDefendedStreamInfo() returns false for unknown label', function () {
            const unknownRep = makeRepresentation();
            unknownRep.id = 'nonexistent_label';
            expect(override.updateDefendedStreamInfo(unknownRep)).to.be.false; // jshint ignore:line
        });

        it('updateDefendedStreamInfo() with same label across multiple calls preserves defense', function () {
            override.getNextSegmentRequest({}, rep); // cycle 0
            override.updateDefendedStreamInfo(rep); // re-query same label
            const r = override.getNextSegmentRequest({}, rep); // should be cycle 1, not cycle 0
            expect(r).to.exist; // jshint ignore:line
            expect(r.index).to.equal(1);
        });

        it('getIsDefended() returns true when defended stream info is set', function () {
            expect(override.getIsDefended()).to.be.true; // jshint ignore:line
        });

        it('getIsDefended() returns false after reset with strictMode false', function () {
            const settings = Settings(context).getInstance();
            settings.update({ dodge: { strictMode: false } });
            override.reset();
            expect(override.getIsDefended()).to.be.false; // jshint ignore:line
            settings.update({ dodge: { strictMode: 'representation' } });
        });
    });

    // Selective buffer (array buffer on data cycles)

    // The long-form buffer target follows a defended stream's plan length (POL-8): its segments and trailing
    // buffer directives, each of which the mock buffer credits a nominal segment, at the segment duration.
    // STALL-3: a request that fails after dash.js's retries is requested again, built from the plan at the same
    // place, and the stream does not move on without it. The handler learns of the failure from the request's own
    // completion, and asks again only for the last request it built.
    describe('a cycle whose download failed', function () {

        beforeEach(function () {
            defenseController.addExtendedManifest(makeManifest());
            override.updateDefendedStreamInfo(rep);
        });

        function fail(request) {
            eventBus.trigger(Events.FRAGMENT_LOADING_COMPLETED,
                { request, response: null, error: { message: 'network' }, sender: {} },
                { streamId: 'stream-1', mediaType: 'video' });
        }

        it('is requested again, its place in the plan unchanged', function () {
            const failed = override.getNextSegmentRequest({}, rep); // cycle 0
            fail(failed);
            const again = override.getNextSegmentRequest({}, rep);
            expect([again.index, again.cyclePosition, again.padding, again.range]).to.deep.equal(
                [failed.index, failed.cyclePosition, failed.padding, failed.range]);
            expect(again).to.not.equal(failed);
            const next = override.getNextSegmentRequest({}, rep);
            expect(next.cyclePosition).to.equal(1);
        });

        it('an init cycle is requested again, and counts as remaining until it is', function () {
            const failed = override.getInitRequest({}, rep); // init[0]
            expect(override.getRemainingInitCycles()).to.equal(1);
            fail(failed);
            expect(override.getRemainingInitCycles()).to.equal(2);
            const again = override.getInitRequest({}, rep);
            expect([again.range, again.full, again.buffer]).to.deep.equal(['0-855', false, false]);
            const last = override.getInitRequest({}, rep);
            expect([last.range, last.full, last.buffer]).to.deep.equal(['856-1711', true, true]);
        });

        // The trailing phase begins when the last content cycle is requested, and a failed request has been
        // requested: the phase does not end while its retry is pending (END-9 reads the handler's state).
        it('the plan\'s last cycle keeps the stream unfinished and trailing until it is requested again', function () {
            override.getNextSegmentRequest({}, rep); // cycle 0
            override.getNextSegmentRequest({}, rep); // cycle 1, the last content cycle
            const failed = override.getNextSegmentRequest({}, rep); // cycle 2, trailing padding, the last
            expect(override.isLastSegmentRequested(rep, NaN)).to.be.true; // jshint ignore:line
            expect(override.getNextSegmentRequest({}, rep)).to.be.null; // jshint ignore:line

            fail(failed);
            expect(override.isLastSegmentRequested(rep, NaN)).to.be.false; // jshint ignore:line
            expect(override.hasUnrequestedCycles()).to.be.true; // jshint ignore:line
            expect(override.getIsTrailing()).to.be.true; // jshint ignore:line

            const again = override.getNextSegmentRequest({}, rep);
            expect([again.cyclePosition, again.trail, again.padding]).to.deep.equal([2, true, true]);
            expect(override.isLastSegmentRequested(rep, NaN)).to.be.true; // jshint ignore:line
            expect(override.hasUnrequestedCycles()).to.be.false; // jshint ignore:line
            expect(override.getIsTrailing()).to.be.false; // jshint ignore:line
        });

        // Built from the plan one at a time, a stream's requests have one in flight; a failure of an earlier one, with
        // later ones built since (no resume between), cannot be requested again without the later ones, and the
        // plan cannot go on without it: the stream stalls (STALL-5), as every failure did before.
        it('a failure of a request that is not the last one built stalls the stream', function () {
            const recordStall = sinon.spy();
            context._dodgeHandler = dodgeHandlerMock({ recordStall });
            const first = override.getNextSegmentRequest({}, rep); // cycle 0
            override.getNextSegmentRequest({}, rep); // cycle 1
            fail(first);
            expect(recordStall.calledOnce, 'Expected the stream to be recorded as stalled').to.be.true; // jshint ignore:line
            expect(recordStall.firstCall.args.slice(0, 2)).to.deep.equal(['stream-1', 'video']);
            context._dodgeHandler = undefined;
        });

        it('a failure of a request built before a resume asks for nothing again and stalls nothing', function () {
            const recordStall = sinon.spy();
            context._dodgeHandler = dodgeHandlerMock({ recordStall });
            segmentsController.getSegmentByTime.callsFake((r, time) => makeSegment(r, Math.floor(time / 4)));
            const before = override.getNextSegmentRequest({}, rep); // cycle 0
            override.getSegmentRequestForTime({}, rep, 4.5);
            fail(before);
            expect(recordStall.called).to.be.false; // jshint ignore:line
            expect(override.getNextSegmentRequest({}, rep).cyclePosition).to.equal(1);
            context._dodgeHandler = undefined;
        });

        it('a seek after the failure resumes where it lands, and the failed cycle is not requested again', function () {
            segmentsController.getSegmentByTime.callsFake((r, time) => makeSegment(r, Math.floor(time / 4)));
            override.getNextSegmentRequest({}, rep); // cycle 0
            const failed = override.getNextSegmentRequest({}, rep); // cycle 1
            fail(failed);
            const resumed = override.getSegmentRequestForTime({}, rep, 4);
            expect([resumed.cyclePosition, resumed.padding]).to.deep.equal([0, true]);
            expect(override.getNextSegmentRequest({}, rep).cyclePosition).to.equal(1);
            expect(override.getNextSegmentRequest({}, rep).cyclePosition).to.equal(2);
        });

        it('a response that did not fail asks for nothing again', function () {
            const answered = override.getNextSegmentRequest({}, rep); // cycle 0
            eventBus.trigger(Events.FRAGMENT_LOADING_COMPLETED,
                { request: answered, response: new ArrayBuffer(8), sender: {} },
                { streamId: 'stream-1', mediaType: 'video' });
            expect(override.getNextSegmentRequest({}, rep).cyclePosition).to.equal(1);
        });

        it('reset() forgets a failed cycle', function () {
            const failed = override.getNextSegmentRequest({}, rep);
            fail(failed);
            override.reset();
            defenseController.addExtendedManifest(makeManifest());
            override.updateDefendedStreamInfo(rep);
            expect(override.hasUnrequestedCycles()).to.be.true; // jshint ignore:line
            expect(override.getNextSegmentRequest({}, rep).cyclePosition).to.equal(0);
            expect(override.getNextSegmentRequest({}, rep).cyclePosition).to.equal(1);
        });
    });

    // A switch that replaces the buffer (a switch of the audio track, or a quality switch the application forces to
    // replace what is buffered): dash.js clears the buffer and asks for media at the playhead, as after a seek.
    // Resumed where the outgoing representation's buffer directives had reached, the new plan left the stretch
    // from the playhead to there unfetched, and playback stood there for good.
    describe('a switch that replaces the buffer', function () {

        function addTracks() {
            const data = [0, 1, 2, 3, 4, 5].map((index) => ({ index, buffer: true }));
            defenseController.addExtendedManifest({
                start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
                streams: [
                    { label: 'rep_en', init: [{ buffer: true }], data },
                    { label: 'rep_de', init: [{ buffer: true }], data }
                ]
            });
        }

        function representationFor(label) {
            const representation = makeRepresentation();
            representation.id = label;
            return representation;
        }

        function replace(mediaType) {
            eventBus.trigger(Events.BUFFER_REPLACEMENT_STARTED, { mediaType, streamId: 'stream-1' },
                { mediaType, streamId: 'stream-1' });
        }

        beforeEach(function () {
            addTracks();
            segmentsController.getSegmentByTime.callsFake((r, time) => makeSegment(r, Math.floor(time / 4)));
            const en = representationFor('rep_en');
            override.updateDefendedStreamInfo(en);
            override.getInitRequest({}, en);
            for (let i = 0; i < 5; i++) {
                override.getNextSegmentRequest({}, en);
            }
        });

        it('resumes at the playhead, not where the outgoing representation\'s buffer directives had reached', function () {
            replace('video');
            const de = representationFor('rep_de');
            override.updateDefendedStreamInfo(de);
            const first = override.getSegmentRequestForTime({}, de, 4.5);
            expect([first.index, first.padding]).to.deep.equal([1, false]);
            expect(override.getNextSegmentRequest({}, de).index).to.equal(2);
        });

        it('the new representation\'s init cycles go out first', function () {
            replace('video');
            const de = representationFor('rep_de');
            override.updateDefendedStreamInfo(de);
            expect(override.getRemainingInitCycles()).to.equal(1);
        });

        it('a replacement of another media type leaves this one\'s switch as it was', function () {
            replace('audio');
            const de = representationFor('rep_de');
            override.updateDefendedStreamInfo(de);
            // Where the outgoing representation's buffer directives had reached (SW-3).
            const first = override.getSegmentRequestForTime({}, de, 4.5);
            expect(first.index).to.equal(4);
        });

        // Each member's real playhead stands where its own holes and stalls left it; the playhead clock is the same
        // in every member of a set (PACE-11). Resumed at the real playhead, members on either side of a segment
        // boundary sent different cycles.
        it('resumes at the playhead clock\'s position, not at the real playhead\'s', function () {
            context._dodgeHandler = dodgeHandlerMock({ getPlayheadClock: () => ({ getTime: () => 9 }) });
            replace('video');
            const de = representationFor('rep_de');
            override.updateDefendedStreamInfo(de);
            const first = override.getSegmentRequestForTime({}, de, 7.9);
            expect([first.index, first.padding]).to.deep.equal([2, false]);
            context._dodgeHandler = undefined;
        });

        // dash.js resumes fragmented text turned back on at the real playhead (StreamProcessor's
        // _onSetFragmentedTextAfterDisabled), which each member's own holes and stalls set, as a switch that replaces
        // the buffer would.
        it('a text track turned back on resumes at the playhead clock\'s position, not at the real playhead\'s', function () {
            mockParent.getType.returns('text');
            context._dodgeHandler = dodgeHandlerMock({ getPlayheadClock: () => ({ getTime: () => 9 }) });
            eventBus.trigger(Events.SET_FRAGMENTED_TEXT_AFTER_DISABLED, {}, { mediaType: 'text', streamId: 'stream-1' });
            const first = override.getSegmentRequestForTime({}, representationFor('rep_en'), 7.9);
            expect([first.index, first.padding]).to.deep.equal([2, false]);
            context._dodgeHandler = undefined;
        });

        // A text response that came in while text was off can have left a segment whole and queued, in one member and
        // not in a set-mate whose pieces of it were still to come; released at the first buffer directive after,
        // it raised that member's text level early, as a switch's queue did (SW-5).
        it('a text track turned back on drops what text had queued', function () {
            mockParent.getType.returns('text');
            const dropQueued = sinon.spy();
            context._dodgeHandler = dodgeHandlerMock({ getPlayheadClock: () => ({ getTime: () => 9 }), dropQueued });
            eventBus.trigger(Events.SET_FRAGMENTED_TEXT_AFTER_DISABLED, {}, { mediaType: 'text', streamId: 'stream-1' });
            expect(dropQueued.calledOnceWith('stream-1', 'text')).to.be.true; // jshint ignore:line
            context._dodgeHandler = undefined;
        });

        it('a text track turned back on changes nothing for another media type, or in another stream', function () {
            context._dodgeHandler = dodgeHandlerMock({ getPlayheadClock: () => ({ getTime: () => 9 }) });
            // This stream is video: it asks for the time it is given, segment 1, not the clock's segment 2.
            eventBus.trigger(Events.SET_FRAGMENTED_TEXT_AFTER_DISABLED, {}, { mediaType: 'text', streamId: 'stream-1' });
            expect(override.getSegmentRequestForTime({}, representationFor('rep_en'), 7.9).index).to.equal(1);
            mockParent.getType.returns('text');
            eventBus.trigger(Events.SET_FRAGMENTED_TEXT_AFTER_DISABLED, {}, { mediaType: 'text', streamId: 'stream-2' });
            expect(override.getSegmentRequestForTime({}, representationFor('rep_en'), 7.9).index).to.equal(1);
            context._dodgeHandler = undefined;
        });
    });

    // A shorter member of a set that replaces its buffer in its trailing padding: its playhead clock stands in the
    // trailing indices, where a longer member's stands in segments. It resumes for the trailing index the clock is
    // at, as a longer member resumes for that segment, and credits no trailing index below it, as a longer member
    // releases no segment below the one it needs.
    describe('a switch that replaces the buffer in the trailing padding', function () {

        beforeEach(function () {
            const data = [{ index: 0, buffer: true }, { index: 1, buffer: true }, { index: 2, buffer: true }]
                .concat([3, 4, 5].map(() => ({ index: 2, padding: true, buffer: true })));
            defenseController.addExtendedManifest({
                start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
                streams: [
                    { label: 'rep_en', init: [{ buffer: true }], data },
                    { label: 'rep_de', init: [{ buffer: true }], data }
                ]
            });
            const en = makeRepresentation();
            en.id = 'rep_en';
            override.updateDefendedStreamInfo(en);
            override.getInitRequest({}, en);
            for (let i = 0; i < 4; i++) {
                override.getNextSegmentRequest({}, en);
            }
            segmentsController.getSegmentByTime.returns(null);
            context._dodgeHandler = dodgeHandlerMock({ getPlayheadClock: () => ({ getTime: () => 16.5 }) });
            eventBus.trigger(Events.BUFFER_REPLACEMENT_STARTED, { mediaType: 'video', streamId: 'stream-1' },
                { mediaType: 'video', streamId: 'stream-1' });
        });

        afterEach(function () {
            context._dodgeHandler = undefined;
        });

        it('resumes for the trailing index the clock is at', function () {
            const de = makeRepresentation();
            de.id = 'rep_de';
            override.updateDefendedStreamInfo(de);
            const first = override.getSegmentRequestForTime({}, de, 11.9);
            expect([first.cyclePosition, first.trail, first.trailingIndex]).to.deep.equal([4, true, 4]);
            expect(override.getIsTrailing()).to.be.true; // jshint ignore:line
            expect(override.getNextSegmentRequest({}, de).trailingIndex).to.equal(5);
        });
    });

    // END-13: a member whose earlier period is shorter than its set's, declared at the set's length, can be sought into
    // that period's trailing padding, which the buffer is cleared for; the resume goes back a burst for the prefetch,
    // as a longer member's goes back to a segment below the one it needs, which it does not release again.
    describe('a seek that clears the buffer, into the trailing padding', function () {

        beforeEach(function () {
            const data = [{ index: 0, buffer: true }, { index: 1, buffer: true }, { index: 2, buffer: true }]
                .concat([3, 4, 5].map(() => ({ index: 2, padding: true, buffer: true })));
            defenseController.addExtendedManifest({
                start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
                streams: [{ label: 'rep0', init: [{ buffer: true }], data, prefetchBursts: 1 }]
            });
            override.updateDefendedStreamInfo(rep);
            override.getInitRequest({}, rep);
            while (override.getNextSegmentRequest({}, rep)) { /* the whole plan */ }
            segmentsController.getSegmentByTime.returns(null);
            override.restartInitCycles(rep, true);
            override.getInitRequest({}, rep);
        });

        it('resumes for the trailing index of the target and credits none below it', function () {
            const first = override.getSegmentRequestForTime({}, rep, 17);
            expect([first.cyclePosition, first.trailingIndex]).to.deep.equal([3, -1]);
            expect(override.getNextSegmentRequest({}, rep).trailingIndex).to.equal(4);
        });

        // SegmentTemplate@duration has a segment wherever the period does, past a member's content too.
        it('credits none below the target where the timeline has a segment there', function () {
            segmentsController.getSegmentByTime.callsFake((r, time) => makeSegment(r, Math.floor(time / 4)));
            const first = override.getSegmentRequestForTime({}, rep, 17);
            expect([first.cyclePosition, first.trailingIndex]).to.deep.equal([3, -1]);
        });

        // A seek of the viewer's into a period from another starts the period's streams afresh, no clear of theirs.
        it('a stream that starts at a target in its trailing padding resumes for its trailing index', function () {
            const fresh = buildOverride(Settings(context).getInstance());
            fresh.updateDefendedStreamInfo(rep);
            fresh.getInitRequest({}, rep);
            const first = fresh.getSegmentRequestForTime({}, rep, 17);
            expect([first.cyclePosition, first.trailingIndex]).to.deep.equal([3, -1]);
        });
    });

    describe('the length of a defended plan', function () {

        function load(data) {
            defenseController.addExtendedManifest({
                start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
                streams: [{ label: 'rep0', init: [{ range: '0-855', buffer: true }], data }]
            });
            override.updateDefendedStreamInfo(rep);
            return override.getDefendedPlanDurationInSeconds(rep);
        }

        it('is the segments at the segment duration when no buffer directive trails', function () {
            expect(load([
                { index: 0, buffer: true },
                { index: 1, buffer: true },
                { index: 1, padding: true }
            ])).to.equal(8);
        });

        it('counts each trailing buffer directive as a segment', function () {
            expect(load([
                { index: 0, buffer: true },
                { index: 1, buffer: true },
                { index: 1, padding: true, buffer: true },
                { index: 1, padding: true, buffer: true }
            ])).to.equal(16);
        });

        it('is the same for a shorter member whose trailing buffer directives make up its segments', function () {
            const longer = load([
                { index: 0, buffer: true },
                { index: 1, buffer: true },
                { index: 2, buffer: true },
                { index: 2, padding: true, buffer: true }
            ]);
            const shorter = load([
                { index: 0, buffer: true },
                { index: 1, buffer: true },
                { index: 1, padding: true, buffer: true },
                { index: 1, padding: true, buffer: true }
            ]);
            expect([longer, shorter]).to.deep.equal([16, 16]);
        });
    });

    describe('Selective buffer (array buffer on data cycles)', function () {

        function makeSelectiveManifest() {
            return {
                start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
                streams: [{
                    label: 'rep0',
                    init: [{ range: '0-855' }, { range: '856-1711', buffer: true }],
                    data: [
                        { index: 0 }, // cycle 0
                        { index: 1, buffer: [0] }, // cycle 1, selective buffer
                        { index: 2, buffer: [] }, // cycle 2, empty array
                        { index: 2, buffer: true }, // cycle 3, closes the window on 1 and 2
                    ]
                }]
            };
        }

        beforeEach(function () {
            defenseController.addExtendedManifest(makeSelectiveManifest());
            override.updateDefendedStreamInfo(rep);
        });

        it('getNextSegmentRequest() at a cycle with buffer = [0], sets buffer = [0] on the request', function () {
            override.getNextSegmentRequest({}, rep); // cycle 0
            const request = override.getNextSegmentRequest({}, rep); // cycle 1 { index: 1, buffer: [0] }
            expect(request.buffer).to.deep.equal([0]);
        });

        it('getNextSegmentRequest() at a cycle with buffer = [], sets buffer = [] on the request', function () {
            override.getNextSegmentRequest({}, rep); // cycle 0
            override.getNextSegmentRequest({}, rep); // cycle 1
            const request = override.getNextSegmentRequest({}, rep); // cycle 2 { index: 2, buffer: [] }
            expect(request.buffer).to.deep.equal([]);
        });
    });

    // Per-cycle quality override (data cycles)

    describe('Per-cycle quality override', function () {

        // Build siblings list and wire it to the adapter stub so the override's
        // _resolveCycleRepresentation can find them via adapter.getVoRepresentations().
        // The list includes currentRep itself at the end, so an integer index of 2
        // resolves to currentRep.
        function makeSiblings(currentRep) {
            const altLow = {
                id: 'rep_low',
                index: 0,
                bandwidth: 250000,
                initialization: 'https://example.com/init_low.m4s',
                segmentInfoType: 'SegmentTemplate',
                segmentDuration: 4,
                timescale: 1,
                range: null,
                path: '',
                mediaInfo: currentRep.mediaInfo,
                adaptation: currentRep.adaptation,
            };
            const altMid = {
                id: 'rep_mid',
                index: 1,
                bandwidth: 500000,
                initialization: 'https://example.com/init_mid.m4s',
                segmentInfoType: 'SegmentTemplate',
                segmentDuration: 4,
                timescale: 1,
                range: null,
                path: '',
                mediaInfo: currentRep.mediaInfo,
                adaptation: currentRep.adaptation,
            };
            adapter.getVoRepresentations.withArgs(currentRep.mediaInfo).returns([altLow, altMid, currentRep]);
            return { altLow, altMid };
        }

        function makeQualityManifest() {
            return {
                start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
                streams: [{
                    label: 'rep0',
                    init: [
                        { range: '0-855', buffer: true },
                        { quality: 'rep_low', range: '0-855', buffer: true },
                        { quality: 1, range: '0-855', buffer: true }
                    ],
                    data: [
                        { index: 0 }, // cycle 0, no override
                        { index: 1, quality: 'rep_low' }, // cycle 1, string override
                        { index: 2, quality: 1, buffer: true }, // cycle 2, integer override -> rep_mid
                    ]
                }]
            };
        }

        it('cycle without quality uses the current representation', function () {
            makeSiblings(rep);
            defenseController.addExtendedManifest(makeQualityManifest());
            override.updateDefendedStreamInfo(rep);

            const request = override.getNextSegmentRequest({}, rep); // cycle 0
            expect(request.representation.id).to.equal('rep0');
            expect(request.bandwidth).to.equal(1000000);
            // segmentsController should have been called with the current rep
            expect(segmentsController.getSegmentByIndex.lastCall.args[0].id).to.equal('rep0');
        });

        it('cycle with string quality resolves to the matching sibling representation', function () {
            const { altLow } = makeSiblings(rep);
            defenseController.addExtendedManifest(makeQualityManifest());
            override.updateDefendedStreamInfo(rep);

            override.getNextSegmentRequest({}, rep); // cycle 0
            const request = override.getNextSegmentRequest({}, rep); // cycle 1, quality: 'rep_low'
            expect(request.representation.id).to.equal('rep_low');
            expect(request.bandwidth).to.equal(altLow.bandwidth);
            expect(segmentsController.getSegmentByIndex.lastCall.args[0].id).to.equal('rep_low');
        });

        it('cycle with integer quality resolves to the representation at that index', function () {
            const { altMid } = makeSiblings(rep);
            defenseController.addExtendedManifest(makeQualityManifest());
            override.updateDefendedStreamInfo(rep);

            override.getNextSegmentRequest({}, rep); // cycle 0
            override.getNextSegmentRequest({}, rep); // cycle 1
            const request = override.getNextSegmentRequest({}, rep); // cycle 2, quality: 1 -> rep_mid
            expect(request.representation.id).to.equal('rep_mid');
            expect(request.bandwidth).to.equal(altMid.bandwidth);
        });

        it('cycle with out-of-range integer quality stalls (returns null, does not fall back)', function () {
            makeSiblings(rep);
            defenseController.addExtendedManifest({
                start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
                streams: [{
                    label: 'rep0',
                    init: [{ range: '0-855', buffer: true }, { quality: 99, range: '0-855', buffer: true }],
                    data: [{ index: 0, quality: 99, buffer: true }]
                }]
            });
            override.updateDefendedStreamInfo(rep);

            const request = override.getNextSegmentRequest({}, rep);
            expect(request).to.be.null; // jshint ignore:line
        });

        it('cycle with unknown string quality stalls (returns null, does not fall back)', function () {
            makeSiblings(rep);
            defenseController.addExtendedManifest({
                start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
                streams: [{
                    label: 'rep0',
                    init: [
                        { range: '0-855', buffer: true },
                        { quality: 'rep_nonexistent', range: '0-855', buffer: true }
                    ],
                    data: [{ index: 0, quality: 'rep_nonexistent', buffer: true }]
                }]
            });
            override.updateDefendedStreamInfo(rep);

            const request = override.getNextSegmentRequest({}, rep);
            expect(request).to.be.null; // jshint ignore:line
        });

        it('cycle with quality override whose alt rep has no segment for the index stalls', function () {
            makeSiblings(rep);
            defenseController.addExtendedManifest({
                start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
                streams: [{
                    label: 'rep0',
                    init: [{ range: '0-855', buffer: true }, { quality: 'rep_low', range: '0-855', buffer: true }],
                    data: [{ index: 0, quality: 'rep_low', buffer: true }]
                }]
            });
            override.updateDefendedStreamInfo(rep);

            // Force the alt rep lookup to miss.
            segmentsController.getSegmentByIndex.callsFake((r) => {
                return r.id === 'rep_low' ? null : makeSegment(r, 0);
            });

            const request = override.getNextSegmentRequest({}, rep);
            expect(request).to.be.null; // jshint ignore:line
        });

        it('failed quality override does not advance lastCycleIndex', function () {
            makeSiblings(rep);
            defenseController.addExtendedManifest({
                start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
                streams: [{
                    label: 'rep0',
                    init: [
                        { range: '0-855', buffer: true },
                        { quality: 'rep_nonexistent', range: '0-855', buffer: true }
                    ],
                    data: [
                        { index: 0, quality: 'rep_nonexistent' },
                        { index: 1, buffer: true },
                    ]
                }]
            });
            override.updateDefendedStreamInfo(rep);

            expect(override.getNextSegmentRequest({}, rep)).to.be.null; // jshint ignore:line
            // Next call re-attempts the same (failing) cycle; lastCycleIndex was not advanced.
            expect(override.getNextSegmentRequest({}, rep)).to.be.null; // jshint ignore:line
            // getLastSegment reflects that no segment has been consumed yet.
            expect(override.getLastSegment()).to.be.null; // jshint ignore:line
        });

        it('quality override does not poison lastSegment cache for a subsequent same-index cycle', function () {
            makeSiblings(rep);
            // Cycle 0: index 0, quality 'rep_low' (overridden).
            // Cycle 1: index 0, no override. Must not reuse lastSegment from cycle 0
            // (which carries rep_low); must re-lookup against current rep.
            defenseController.addExtendedManifest({
                start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
                streams: [{
                    label: 'rep0',
                    init: [{ range: '0-855', buffer: true }, { quality: 'rep_low', range: '0-855', buffer: true }],
                    data: [
                        { index: 0, range: '0-999', quality: 'rep_low' },
                        { index: 0, range: '1000-', buffer: true },
                    ]
                }]
            });
            override.updateDefendedStreamInfo(rep);

            const r0 = override.getNextSegmentRequest({}, rep); // cycle 0, override
            expect(r0.representation.id).to.equal('rep_low');

            const r1 = override.getNextSegmentRequest({}, rep); // cycle 1, no override
            expect(r1.representation.id).to.equal('rep0');
            expect(r1.bandwidth).to.equal(1000000);
        });

        it('getSegmentRequestForTime with unresolvable quality override stalls (returns null)', function () {
            makeSiblings(rep);
            defenseController.addExtendedManifest({
                start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
                streams: [{
                    label: 'rep0',
                    init: [
                        { range: '0-855', buffer: true },
                        { quality: 'rep_nonexistent', range: '0-855', buffer: true }
                    ],
                    data: [{ index: 0, quality: 'rep_nonexistent', buffer: true }]
                }]
            });
            override.updateDefendedStreamInfo(rep);
            segmentsController.getSegmentByTime.callsFake((r, time) => makeSegment(r, Math.floor(time / 4)));

            const request = override.getSegmentRequestForTime({}, rep, 0);
            expect(request).to.be.null; // jshint ignore:line
        });

        it('getSegmentRequestForTime honors quality override via re-lookup', function () {
            const { altLow } = makeSiblings(rep);
            defenseController.addExtendedManifest({
                start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
                streams: [{
                    label: 'rep0',
                    init: [{ range: '0-855', buffer: true }, { quality: 'rep_low', range: '0-855', buffer: true }],
                    data: [
                        { index: 0, buffer: true },
                        { index: 1, quality: 'rep_low', buffer: true },
                    ]
                }]
            });
            override.updateDefendedStreamInfo(rep);
            segmentsController.getSegmentByTime.callsFake((r, time) => makeSegment(r, Math.floor(time / 4)));

            // time = 4, segment index 1, cycle 1 has quality 'rep_low'
            const request = override.getSegmentRequestForTime({}, rep, 4);
            expect(request.representation.id).to.equal('rep_low');
            expect(request.bandwidth).to.equal(altLow.bandwidth);
        });

        it('getNextSegmentRequest sets homeRepresentationId when quality override resolves to a different representation', function () {
            makeSiblings(rep);
            defenseController.addExtendedManifest(makeQualityManifest());
            override.updateDefendedStreamInfo(rep);

            override.getNextSegmentRequest({}, rep); // cycle 0, no override
            const request = override.getNextSegmentRequest({}, rep); // cycle 1, quality: 'rep_low'
            expect(request.homeRepresentationId).to.equal('rep0');
        });

        // What ABR hears of the cycle carries the representation the stream plays (SW-10).
        it('getNextSegmentRequest carries the home representation itself when quality override resolves to a different one', function () {
            makeSiblings(rep);
            defenseController.addExtendedManifest(makeQualityManifest());
            override.updateDefendedStreamInfo(rep);

            override.getNextSegmentRequest({}, rep); // cycle 0, no override
            const request = override.getNextSegmentRequest({}, rep); // cycle 1, quality: 'rep_low'
            expect(request.homeRepresentation).to.equal(rep);
        });

        it('getNextSegmentRequest does not set homeRepresentationId when no quality override', function () {
            makeSiblings(rep);
            defenseController.addExtendedManifest(makeQualityManifest());
            override.updateDefendedStreamInfo(rep);

            const request = override.getNextSegmentRequest({}, rep); // cycle 0, no override
            expect(request.homeRepresentationId).to.be.undefined; // jshint ignore:line
        });

        it('getNextSegmentRequest does not set homeRepresentationId when quality matches home rep', function () {
            makeSiblings(rep);
            defenseController.addExtendedManifest({
                start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
                streams: [{
                    label: 'rep0',
                    init: [{ range: '0-855', buffer: true }],
                    data: [{ index: 0, quality: 'rep0', buffer: true }]
                }]
            });
            override.updateDefendedStreamInfo(rep);

            const request = override.getNextSegmentRequest({}, rep);
            expect(request).to.exist; // jshint ignore:line
            expect(request.homeRepresentationId).to.be.undefined; // jshint ignore:line
            expect(request.representation.id).to.equal('rep0');
        });

        it('getSegmentRequestForTime sets homeRepresentationId when quality override is active', function () {
            makeSiblings(rep);
            defenseController.addExtendedManifest({
                start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
                streams: [{
                    label: 'rep0',
                    init: [{ range: '0-855', buffer: true }, { quality: 'rep_low', range: '0-855', buffer: true }],
                    data: [
                        { index: 0, buffer: true },
                        { index: 1, quality: 'rep_low', buffer: true },
                    ]
                }]
            });
            override.updateDefendedStreamInfo(rep);
            segmentsController.getSegmentByTime.callsFake((r, time) => makeSegment(r, Math.floor(time / 4)));

            const request = override.getSegmentRequestForTime({}, rep, 4); // segment 1, quality override
            expect(request.homeRepresentationId).to.equal('rep0');
        });

        it('getSegmentRequestForTime does not set homeRepresentationId when no quality override', function () {
            makeSiblings(rep);
            defenseController.addExtendedManifest({
                start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
                streams: [{
                    label: 'rep0',
                    init: [{ range: '0-855', buffer: true }, { quality: 'rep_low', range: '0-855', buffer: true }],
                    data: [
                        { index: 0, buffer: true },
                        { index: 1, quality: 'rep_low', buffer: true },
                    ]
                }]
            });
            override.updateDefendedStreamInfo(rep);
            segmentsController.getSegmentByTime.callsFake((r, time) => makeSegment(r, Math.floor(time / 4)));

            const request = override.getSegmentRequestForTime({}, rep, 0); // segment 0, no override
            expect(request.homeRepresentationId).to.be.undefined; // jshint ignore:line
        });

        it('cycle quality override with no siblings available stalls (returns null)', function () {
            adapter.getVoRepresentations.returns(null);
            defenseController.addExtendedManifest({
                start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
                streams: [{
                    label: 'rep0',
                    init: [{ range: '0-855', buffer: true }, { quality: 'rep_low', range: '0-855', buffer: true }],
                    data: [{ index: 0, quality: 'rep_low', buffer: true }]
                }]
            });
            override.updateDefendedStreamInfo(rep);

            const request = override.getNextSegmentRequest({}, rep);
            expect(request).to.be.null; // jshint ignore:line
        });

        it('cycle with quality: null uses the current representation (no override)', function () {
            makeSiblings(rep);
            defenseController.addExtendedManifest({
                start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
                streams: [{
                    label: 'rep0',
                    init: [{ range: '0-855', buffer: true }],
                    data: [{ index: 0, quality: null, buffer: true }]
                }]
            });
            override.updateDefendedStreamInfo(rep);

            const request = override.getNextSegmentRequest({}, rep);
            expect(request).to.exist; // jshint ignore:line
            expect(request.representation.id).to.equal('rep0');
        });
    });

    // Request URL query parameter

    describe('Request URL query parameter', function () {
        let paddingContext, paddingRegistry, paddingRep, paddingParent, paddingOverride;

        beforeEach(function () {
            paddingContext = {};
            Debug(paddingContext).getInstance();
            paddingRegistry = DefenseRegistry(paddingContext).getInstance();
            paddingRegistry.reset();

            paddingRep = makeRepresentation();

            paddingParent = {
                getInitRequest: sinon.stub().returns(null),
                getNextSegmentRequest: sinon.stub().returns(null),
                reset: sinon.stub(),
                reset: sinon.stub(),
                initialize: sinon.stub(),
                getStreamInfo: sinon.stub().returns({ manifestInfo: { isDynamic: false } }),
                getType: sinon.stub().returns('video'),
            };

            // baseURLController returns a real base URL so the padding branch is entered
            const realBaseURLController = {
                resolve: () => ({ url: 'https://example.com/', serviceLocation: 'example.com', queryParams: {} })
            };

            // Segments use a relative $Number$ template URL
            const templateSegmentsController = {
                getSegmentByIndex: sinon.stub().callsFake(
                    (r, idx) => makeTemplateSegment(r, idx, 'seg_$Number$.m4s')),
                getSegmentByTime: sinon.stub().returns(null),
            };

            paddingOverride = DodgeDashHandlerOverride.call(
                { context: paddingContext, parent: paddingParent, factory: {} },
                {
                    eventBus: EventBus(paddingContext).getInstance(),
                    adapter: { getVoRepresentations: sinon.stub().returns([]) },
                    debug: Debug(paddingContext).getInstance(),
                    settings: Settings(paddingContext).getInstance(),
                    urlUtils: URLUtils(paddingContext).getInstance(),
                    segmentsController: templateSegmentsController,
                    baseURLController: realBaseURLController,
                    timelineConverter: objectsHelper.getDummyTimelineConverter(),
                    playbackController: {
                        getTimeSinceStreamEnd: sinon.stub().returns(0),
                        getStreamEndTime: sinon.stub().returns(100),
                    },
                }
            );

            paddingRegistry.addExtendedManifest({
                start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
                streams: [{
                    label: 'rep0',
                    init: [{}],
                    data: [
                        { index: 0, buffer: true }, // cycle 0, 1-digit segment index
                        { index: 10, buffer: true }, // cycle 1, 2-digit segment index
                    ]
                }]
            });
            paddingOverride.updateDefendedStreamInfo(paddingRep);
        });

        it('relative template URL, queryParams.padding is set on the request', function () {
            const request = paddingOverride.getNextSegmentRequest({}, paddingRep); // cycle 0, index 0
            expect(request.queryParams).to.exist; // jshint ignore:line
            expect(request.queryParams.padding).to.be.a('string');
            expect(request.queryParams.padding.length).to.be.greaterThan(0);
        });




        // Every URL shape must carry the cache-busting value. Dodge re-requests
        // the same segment across cycles, so identical URLs let the browser
        // cache satisfy a padding cycle and it never reaches the wire.

        it('absolute media URL: request carries the cache-busting query parameter', function () {
            // `override` uses makeSegment, whose media URL is absolute, so the
            // BaseURL resolution branch is skipped entirely.
            defenseController.addExtendedManifest(makeManifest());
            override.updateDefendedStreamInfo(rep);
            const request = override.getNextSegmentRequest({}, rep);
            expect(request.queryParams.padding).to.be.a('string');
            expect(request.queryParams.padding.length).to.be.greaterThan(0);
        });

        it('media URL identical to the BaseURL: request carries the cache-busting query parameter', function () {
            // The single-file shape, where the resolved media URL is the BaseURL
            // itself and the resolution branch is skipped for a second reason.
            const ctx = createDodgeContext();
            Debug(ctx).getInstance();
            const registry = DefenseRegistry(ctx).getInstance();
            registry.reset();

            const localRep = makeRepresentation();
            const localParent = {
                getInitRequest: sinon.stub().returns(null),
                getNextSegmentRequest: sinon.stub().returns(null),
                reset: sinon.stub(),
                reset: sinon.stub(),
                initialize: sinon.stub(),
                getStreamInfo: sinon.stub().returns({ manifestInfo: { isDynamic: false } }),
                getType: sinon.stub().returns('video'),
            };
            const localSegmentsController = {
                getSegmentByIndex: sinon.stub().callsFake(
                    (r, idx) => makeTemplateSegment(r, idx, 'https://example.com/video.mp4')),
                getSegmentByTime: sinon.stub().returns(null),
            };
            const localOverride = DodgeDashHandlerOverride.call(
                { context: ctx, parent: localParent, factory: {} },
                {
                    eventBus: EventBus(ctx).getInstance(),
                    adapter: { getVoRepresentations: sinon.stub().returns([]) },
                    debug: Debug(ctx).getInstance(),
                    settings: Settings(ctx).getInstance(),
                    urlUtils: URLUtils(ctx).getInstance(),
                    segmentsController: localSegmentsController,
                    baseURLController: {
                        resolve: () => ({
                            url: 'https://example.com/video.mp4',
                            serviceLocation: 'example.com',
                            queryParams: {}
                        })
                    },
                    timelineConverter: objectsHelper.getDummyTimelineConverter(),
                    playbackController: {
                        getTimeSinceStreamEnd: sinon.stub().returns(0),
                        getStreamEndTime: sinon.stub().returns(100),
                    },
                }
            );
            registry.addExtendedManifest({
                start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
                streams: [{
                    label: 'rep0',
                    init: [{}],
                    data: [{ index: 0, buffer: true }]
                }]
            });
            localOverride.updateDefendedStreamInfo(localRep);

            const request = localOverride.getNextSegmentRequest({}, localRep);
            expect(request.queryParams.padding).to.be.a('string');
            expect(request.queryParams.padding.length).to.be.greaterThan(0);
        });

        // BaseURLController resolves nothing when every BaseURL is excluded or the MPD's are relative with nothing
        // above them; an absolute media URL needs none.
        it('no BaseURL resolved: an absolute media URL is requested as it stands, with the cache-busting parameter', function () {
            const ctx = createDodgeContext();
            Debug(ctx).getInstance();
            const registry = DefenseRegistry(ctx).getInstance();
            registry.reset();
            const localRep = makeRepresentation();
            const localOverride = DodgeDashHandlerOverride.call(
                {
                    context: ctx, factory: {}, parent: {
                        getInitRequest: sinon.stub().returns(null),
                        getNextSegmentRequest: sinon.stub().returns(null),
                        reset: sinon.stub(),
                        initialize: sinon.stub(),
                        getStreamInfo: sinon.stub().returns({ manifestInfo: { isDynamic: false } }),
                        getType: sinon.stub().returns('video'),
                    }
                },
                {
                    eventBus: EventBus(ctx).getInstance(),
                    adapter: { getVoRepresentations: sinon.stub().returns([]) },
                    debug: Debug(ctx).getInstance(),
                    settings: Settings(ctx).getInstance(),
                    urlUtils: URLUtils(ctx).getInstance(),
                    segmentsController: {
                        getSegmentByIndex: sinon.stub().callsFake(
                            (r, idx) => makeTemplateSegment(r, idx, 'https://cdn.example.com/seg_$Number$.m4s')),
                        getSegmentByTime: sinon.stub().returns(null),
                    },
                    baseURLController: { resolve: () => undefined },
                    timelineConverter: objectsHelper.getDummyTimelineConverter(),
                    playbackController: {
                        getTimeSinceStreamEnd: sinon.stub().returns(0),
                        getStreamEndTime: sinon.stub().returns(100),
                    },
                }
            );
            registry.addExtendedManifest({
                start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
                streams: [{ label: 'rep0', init: [{}], data: [{ index: 3, buffer: true }] }]
            });
            localOverride.updateDefendedStreamInfo(localRep);

            const request = localOverride.getNextSegmentRequest({}, localRep);
            expect(request.url).to.equal('https://cdn.example.com/seg_3.m4s');
            expect(request.queryParams.padding).to.be.a('string');
        });

        // BaseURL.queryParams isolation: each generated request must own its
        // queryParams object. Aliasing the BaseURL's object causes padding values
        // to be silently overwritten when another request is generated against the
        // same BaseURL, which (combined with HTTPLoader's retry path appending
        // request.queryParams to request.url) produces duplicate
        // `?padding=X&padding=Y` query parameters on the wire.

        it('request.queryParams is not the BaseURL.queryParams object (cloned, not aliased)', function () {
            // Use a baseURLController whose resolve() returns the same baseURL
            // object on every call so we can detect aliasing.
            const sharedBaseURL = { url: 'https://example.com/', serviceLocation: 'example.com', queryParams: {} };
            const stableBaseURLController = { resolve: () => sharedBaseURL };

            const ctx = createDodgeContext();
            Debug(ctx).getInstance();
            const registry = DefenseRegistry(ctx).getInstance();
            registry.reset();

            const localRep = makeRepresentation();
            const localParent = {
                getInitRequest: sinon.stub().returns(null),
                getNextSegmentRequest: sinon.stub().returns(null),
                reset: sinon.stub(),
                reset: sinon.stub(),
                initialize: sinon.stub(),
                getStreamInfo: sinon.stub().returns({ manifestInfo: { isDynamic: false } }),
                getType: sinon.stub().returns('video'),
            };
            const localSegmentsController = {
                getSegmentByIndex: sinon.stub().callsFake(
                    (r, idx) => makeTemplateSegment(r, idx, 'seg_$Number$.m4s')),
                getSegmentByTime: sinon.stub().returns(null),
            };
            const localOverride = DodgeDashHandlerOverride.call(
                { context: ctx, parent: localParent, factory: {} },
                {
                    eventBus: EventBus(ctx).getInstance(),
                    adapter: { getVoRepresentations: sinon.stub().returns([]) },
                    debug: Debug(ctx).getInstance(),
                    settings: Settings(ctx).getInstance(),
                    urlUtils: URLUtils(ctx).getInstance(),
                    segmentsController: localSegmentsController,
                    baseURLController: stableBaseURLController,
                    timelineConverter: objectsHelper.getDummyTimelineConverter(),
                    playbackController: {
                        getTimeSinceStreamEnd: sinon.stub().returns(0),
                        getStreamEndTime: sinon.stub().returns(100),
                    },
                }
            );
            registry.addExtendedManifest({
                start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
                streams: [{
                    label: 'rep0',
                    init: [{}],
                    data: [{ index: 0, buffer: true }, { index: 1, buffer: true }]
                }]
            });
            localOverride.updateDefendedStreamInfo(localRep);

            const request = localOverride.getNextSegmentRequest({}, localRep);

            expect(request.queryParams).to.exist; // jshint ignore:line
            expect(request.queryParams).to.not.equal(sharedBaseURL.queryParams);
        });

        it('baseURL.queryParams is not mutated by request generation', function () {
            const sharedBaseURL = { url: 'https://example.com/', serviceLocation: 'example.com', queryParams: {} };
            const stableBaseURLController = { resolve: () => sharedBaseURL };

            const ctx = createDodgeContext();
            Debug(ctx).getInstance();
            const registry = DefenseRegistry(ctx).getInstance();
            registry.reset();

            const localRep = makeRepresentation();
            const localParent = {
                getInitRequest: sinon.stub().returns(null),
                getNextSegmentRequest: sinon.stub().returns(null),
                reset: sinon.stub(),
                reset: sinon.stub(),
                initialize: sinon.stub(),
                getStreamInfo: sinon.stub().returns({ manifestInfo: { isDynamic: false } }),
                getType: sinon.stub().returns('video'),
            };
            const localSegmentsController = {
                getSegmentByIndex: sinon.stub().callsFake(
                    (r, idx) => makeTemplateSegment(r, idx, 'seg_$Number$.m4s')),
                getSegmentByTime: sinon.stub().returns(null),
            };
            const localOverride = DodgeDashHandlerOverride.call(
                { context: ctx, parent: localParent, factory: {} },
                {
                    eventBus: EventBus(ctx).getInstance(),
                    adapter: { getVoRepresentations: sinon.stub().returns([]) },
                    debug: Debug(ctx).getInstance(),
                    settings: Settings(ctx).getInstance(),
                    urlUtils: URLUtils(ctx).getInstance(),
                    segmentsController: localSegmentsController,
                    baseURLController: stableBaseURLController,
                    timelineConverter: objectsHelper.getDummyTimelineConverter(),
                    playbackController: {
                        getTimeSinceStreamEnd: sinon.stub().returns(0),
                        getStreamEndTime: sinon.stub().returns(100),
                    },
                }
            );
            registry.addExtendedManifest({
                start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
                streams: [{
                    label: 'rep0',
                    init: [{}],
                    data: [{ index: 0, buffer: true }, { index: 1, buffer: true }]
                }]
            });
            localOverride.updateDefendedStreamInfo(localRep);

            localOverride.getNextSegmentRequest({}, localRep);
            localOverride.getNextSegmentRequest({}, localRep);

            // The BaseURL's queryParams object must not have been written to.
            expect(sharedBaseURL.queryParams).to.deep.equal({});
        });

        it('request.queryParams.padding is stable across subsequent generated requests against the same BaseURL', function () {
            const sharedBaseURL = { url: 'https://example.com/', serviceLocation: 'example.com', queryParams: {} };
            const stableBaseURLController = { resolve: () => sharedBaseURL };

            const ctx = createDodgeContext();
            Debug(ctx).getInstance();
            const registry = DefenseRegistry(ctx).getInstance();
            registry.reset();

            const localRep = makeRepresentation();
            const localParent = {
                getInitRequest: sinon.stub().returns(null),
                getNextSegmentRequest: sinon.stub().returns(null),
                reset: sinon.stub(),
                reset: sinon.stub(),
                initialize: sinon.stub(),
                getStreamInfo: sinon.stub().returns({ manifestInfo: { isDynamic: false } }),
                getType: sinon.stub().returns('video'),
            };
            const localSegmentsController = {
                getSegmentByIndex: sinon.stub().callsFake(
                    (r, idx) => makeTemplateSegment(r, idx, 'seg_$Number$.m4s')),
                getSegmentByTime: sinon.stub().returns(null),
            };
            const localOverride = DodgeDashHandlerOverride.call(
                { context: ctx, parent: localParent, factory: {} },
                {
                    eventBus: EventBus(ctx).getInstance(),
                    adapter: { getVoRepresentations: sinon.stub().returns([]) },
                    debug: Debug(ctx).getInstance(),
                    settings: Settings(ctx).getInstance(),
                    urlUtils: URLUtils(ctx).getInstance(),
                    segmentsController: localSegmentsController,
                    baseURLController: stableBaseURLController,
                    timelineConverter: objectsHelper.getDummyTimelineConverter(),
                    playbackController: {
                        getTimeSinceStreamEnd: sinon.stub().returns(0),
                        getStreamEndTime: sinon.stub().returns(100),
                    },
                }
            );
            registry.addExtendedManifest({
                start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
                streams: [{
                    label: 'rep0',
                    init: [{}],
                    data: [{ index: 0, buffer: true }, { index: 1, buffer: true }]
                }]
            });
            localOverride.updateDefendedStreamInfo(localRep);

            const requestA = localOverride.getNextSegmentRequest({}, localRep);
            const paddingA = requestA.queryParams.padding;

            const requestB = localOverride.getNextSegmentRequest({}, localRep);

            // Two distinct queryParams objects (no aliasing).
            expect(requestA.queryParams).to.not.equal(requestB.queryParams);
            // requestA's padding value must not have been overwritten by
            // requestB's generation.
            expect(requestA.queryParams.padding).to.equal(paddingA);
            expect(requestA.queryParams.padding).to.not.equal(requestB.queryParams.padding);
        });

    });

    // Strict mode

    describe('strictMode = invalid value (fails closed)', function () {
        let settings;

        // An unrecognized value must not fall through to the vanilla handler.
        // Before validation these calls delegated to the parent, emitting
        // undefended requests with no diagnostic at all.
        beforeEach(function () {
            settings = Settings(context).getInstance();
            settings.update({ dodge: { strictMode: 'Representation' } });
        });

        afterEach(function () {
            settings.update({ dodge: { strictMode: false } });
        });

        it('with extended manifest loaded but unknown label, getInitRequest returns null', function () {
            defenseController.addExtendedManifest(makeManifest());
            const unknownRep = Object.assign({}, rep, { id: 'unknown_label' });
            override.updateDefendedStreamInfo(unknownRep);
            const result = override.getInitRequest({}, unknownRep);
            expect(mockParent.getInitRequest.called).to.be.false; // jshint ignore:line
            expect(result).to.be.null; // jshint ignore:line
        });

        it('with extended manifest loaded but unknown label, getNextSegmentRequest returns null', function () {
            defenseController.addExtendedManifest(makeManifest());
            const unknownRep = Object.assign({}, rep, { id: 'unknown_label', segmentInfoType: 'SegmentTemplate' });
            override.updateDefendedStreamInfo(unknownRep);
            const result = override.getNextSegmentRequest({}, unknownRep);
            expect(mockParent.getNextSegmentRequest.called).to.be.false; // jshint ignore:line
            expect(result).to.be.null; // jshint ignore:line
        });

        it('with a known label, defended requests are still generated normally', function () {
            defenseController.addExtendedManifest(makeManifest());
            override.updateDefendedStreamInfo(rep);
            const result = override.getNextSegmentRequest({}, rep);
            expect(result).to.exist; // jshint ignore:line
            expect(mockParent.getNextSegmentRequest.called).to.be.false; // jshint ignore:line
        });
    });

    // CFG-7: the mode the defense set was accepted under holds until the set is dropped.
    describe('strictMode lowered after the defense set was accepted', function () {
        let settings;

        beforeEach(function () {
            settings = Settings(context).getInstance();
            settings.update({ dodge: { strictMode: false } });
        });

        afterEach(function () {
            settings.update({ dodge: { strictMode: false } });
        });

        it('a representation without an entry is still not requested', function () {
            defenseController.addExtendedManifest(makeManifest());
            defenseController.setStrictModeAtLoad('representation');
            const unknownRep = Object.assign({}, rep, { id: 'unknown_label' });
            override.updateDefendedStreamInfo(unknownRep);
            const result = override.getInitRequest({}, unknownRep);
            expect(mockParent.getInitRequest.called).to.be.false; // jshint ignore:line
            expect(result).to.be.null; // jshint ignore:line
        });
    });

    describe('strictMode = representation', function () {
        let settings;

        beforeEach(function () {
            settings = Settings(context).getInstance();
            settings.update({ dodge: { strictMode: 'representation' } });
        });

        afterEach(function () {
            settings.update({ dodge: { strictMode: false } });
        });

        it('with no extended manifest loaded, falls back to parent (hasContent() = false)', function () {
            // Registry is empty, we should fall back
            const result = override.getInitRequest({}, rep);
            expect(mockParent.getInitRequest.calledOnce).to.be.true; // jshint ignore:line
            expect(result).to.deep.equal({ parentInit: true });
        });

        // A plain MPD with the module loaded plays as dash.js's: nothing is blocked, so nothing is reported as blocked.
        it('with no extended manifest loaded, logs no error for a representation no defense covers', function () {
            const loggerSpy = {
                fatal: sinon.spy(), error: sinon.spy(), warn: sinon.spy(), info: sinon.spy(), debug: sinon.spy()
            };
            const getLogger = sinon.stub(Debug(context).getInstance(), 'getLogger').returns(loggerSpy);
            try {
                override = buildOverride(Settings(context).getInstance());
            } finally {
                getLogger.restore();
            }
            override.updateDefendedStreamInfo(rep);
            expect(loggerSpy.error.called).to.be.false; // jshint ignore:line
        });

        it('with no extended manifest loaded, getNextSegmentRequestIdempotent falls back to parent (hasContent() = false)', function () {
            const result = override.getNextSegmentRequestIdempotent({}, rep);
            expect(mockParent.getNextSegmentRequestIdempotent.calledOnce).to.be.true; // jshint ignore:line
            expect(result).to.deep.equal({ idempotent: true });
        });

        it('with extended manifest loaded but unknown label, getInitRequest returns null', function () {
            defenseController.addExtendedManifest(makeManifest());
            const unknownRep = Object.assign({}, rep, { id: 'unknown_label' });
            override.updateDefendedStreamInfo(unknownRep);
            const result = override.getInitRequest({}, unknownRep);
            expect(mockParent.getInitRequest.called).to.be.false; // jshint ignore:line
            expect(result).to.be.null; // jshint ignore:line
        });

        it('with extended manifest loaded but unknown label, getNextSegmentRequest returns null', function () {
            defenseController.addExtendedManifest(makeManifest());
            const unknownRep = Object.assign({}, rep, { id: 'unknown_label', segmentInfoType: 'SegmentTemplate' });
            override.updateDefendedStreamInfo(unknownRep);
            const result = override.getNextSegmentRequest({}, unknownRep);
            expect(mockParent.getNextSegmentRequest.called).to.be.false; // jshint ignore:line
            expect(result).to.be.null; // jshint ignore:line
        });

        it('with extended manifest loaded but unknown label, getSegmentRequestForTime returns null', function () {
            defenseController.addExtendedManifest(makeManifest());
            const unknownRep = Object.assign({}, rep, { id: 'unknown_label', segmentInfoType: 'SegmentTemplate' });
            override.updateDefendedStreamInfo(unknownRep);
            const result = override.getSegmentRequestForTime({}, unknownRep, 0);
            expect(mockParent.getSegmentRequestForTime.called).to.be.false; // jshint ignore:line
            expect(result).to.be.null; // jshint ignore:line
        });

        it('with extended manifest loaded but unknown label, isLastSegmentRequested returns false without calling parent', function () {
            defenseController.addExtendedManifest(makeManifest());
            const unknownRep = Object.assign({}, rep, { id: 'unknown_label' });
            override.updateDefendedStreamInfo(unknownRep);
            const result = override.isLastSegmentRequested(unknownRep, NaN);
            expect(mockParent.isLastSegmentRequested.called).to.be.false; // jshint ignore:line
            expect(result).to.be.false; // jshint ignore:line
        });

        // dash.js's own repeat of a stream whose requests the override made has no last segment, and asks for the
        // first.
        it('with extended manifest loaded but unknown label, repeatSegmentRequest returns null', function () {
            mockParent.repeatSegmentRequest = sinon.stub().returns({ parentRepeat: true });
            override = buildOverride(Settings(context).getInstance());
            defenseController.addExtendedManifest(makeManifest());
            const unknownRep = Object.assign({}, rep, { id: 'unknown_label', segmentInfoType: 'SegmentTemplate' });
            override.updateDefendedStreamInfo(unknownRep);
            const result = override.repeatSegmentRequest({}, unknownRep);
            expect(mockParent.repeatSegmentRequest.called).to.be.false; // jshint ignore:line
            expect(result).to.be.null; // jshint ignore:line
        });

        it('with extended manifest loaded but unknown label, getNextSegmentRequestIdempotent returns null', function () {
            defenseController.addExtendedManifest(makeManifest());
            const unknownRep = Object.assign({}, rep, { id: 'unknown_label', segmentInfoType: 'SegmentTemplate' });
            override.updateDefendedStreamInfo(unknownRep);
            const result = override.getNextSegmentRequestIdempotent({}, unknownRep);
            expect(mockParent.getNextSegmentRequestIdempotent.called).to.be.false; // jshint ignore:line
            expect(result).to.be.null; // jshint ignore:line
        });

        it('with extended manifest loaded and known label, defense still works normally', function () {
            defenseController.addExtendedManifest(makeManifest());
            override.updateDefendedStreamInfo(rep);
            const request = override.getInitRequest({}, rep);
            expect(mockParent.getInitRequest.called).to.be.false; // jshint ignore:line
            expect(request).to.exist; // jshint ignore:line
        });
    });

    describe('strictMode = manifest', function () {
        let settings;

        beforeEach(function () {
            settings = Settings(context).getInstance();
            settings.update({ dodge: { strictMode: 'manifest' } });
        });

        afterEach(function () {
            settings.update({ dodge: { strictMode: false } });
        });

        it('with extended manifest loaded but unknown label, getInitRequest returns null', function () {
            defenseController.addExtendedManifest(makeManifest());
            const unknownRep = Object.assign({}, rep, { id: 'unknown_label' });
            override.updateDefendedStreamInfo(unknownRep);
            const result = override.getInitRequest({}, unknownRep);
            expect(mockParent.getInitRequest.called).to.be.false; // jshint ignore:line
            expect(result).to.be.null; // jshint ignore:line
        });

        it('with extended manifest loaded but unknown label, getNextSegmentRequest returns null', function () {
            defenseController.addExtendedManifest(makeManifest());
            const unknownRep = Object.assign({}, rep, { id: 'unknown_label', segmentInfoType: 'SegmentTemplate' });
            override.updateDefendedStreamInfo(unknownRep);
            const result = override.getNextSegmentRequest({}, unknownRep);
            expect(mockParent.getNextSegmentRequest.called).to.be.false; // jshint ignore:line
            expect(result).to.be.null; // jshint ignore:line
        });

        it('with extended manifest loaded but unknown label, getSegmentRequestForTime returns null', function () {
            defenseController.addExtendedManifest(makeManifest());
            const unknownRep = Object.assign({}, rep, { id: 'unknown_label', segmentInfoType: 'SegmentTemplate' });
            override.updateDefendedStreamInfo(unknownRep);
            const result = override.getSegmentRequestForTime({}, unknownRep, 0);
            expect(mockParent.getSegmentRequestForTime.called).to.be.false; // jshint ignore:line
            expect(result).to.be.null; // jshint ignore:line
        });

        it('with extended manifest loaded but unknown label, isLastSegmentRequested returns false without calling parent', function () {
            defenseController.addExtendedManifest(makeManifest());
            const unknownRep = Object.assign({}, rep, { id: 'unknown_label' });
            override.updateDefendedStreamInfo(unknownRep);
            const result = override.isLastSegmentRequested(unknownRep, NaN);
            expect(mockParent.isLastSegmentRequested.called).to.be.false; // jshint ignore:line
            expect(result).to.be.false; // jshint ignore:line
        });

        it('with extended manifest loaded but unknown label, getNextSegmentRequestIdempotent returns null', function () {
            defenseController.addExtendedManifest(makeManifest());
            const unknownRep = Object.assign({}, rep, { id: 'unknown_label', segmentInfoType: 'SegmentTemplate' });
            override.updateDefendedStreamInfo(unknownRep);
            const result = override.getNextSegmentRequestIdempotent({}, unknownRep);
            expect(mockParent.getNextSegmentRequestIdempotent.called).to.be.false; // jshint ignore:line
            expect(result).to.be.null; // jshint ignore:line
        });

        it('with extended manifest loaded and known label, defense still works normally', function () {
            defenseController.addExtendedManifest(makeManifest());
            override.updateDefendedStreamInfo(rep);
            const request = override.getInitRequest({}, rep);
            expect(mockParent.getInitRequest.called).to.be.false; // jshint ignore:line
            expect(request).to.exist; // jshint ignore:line
        });
    });

    describe('strictMode = max', function () {
        let settings;

        beforeEach(function () {
            settings = Settings(context).getInstance();
            settings.update({ dodge: { strictMode: 'max' } });
        });

        afterEach(function () {
            settings.update({ dodge: { strictMode: false } });
        });

        it('with no extended manifest loaded, falls back to parent (hasContent() = false)', function () {
            const result = override.getInitRequest({}, rep);
            expect(mockParent.getInitRequest.calledOnce).to.be.true; // jshint ignore:line
            expect(result).to.deep.equal({ parentInit: true });
        });

        it('with extended manifest loaded but unknown label, getInitRequest returns null', function () {
            defenseController.addExtendedManifest(makeManifest());
            const unknownRep = Object.assign({}, rep, { id: 'unknown_label' });
            override.updateDefendedStreamInfo(unknownRep);
            const result = override.getInitRequest({}, unknownRep);
            expect(mockParent.getInitRequest.called).to.be.false; // jshint ignore:line
            expect(result).to.be.null; // jshint ignore:line
        });

        it('with extended manifest loaded but unknown label, getNextSegmentRequest returns null', function () {
            defenseController.addExtendedManifest(makeManifest());
            const unknownRep = Object.assign({}, rep, { id: 'unknown_label', segmentInfoType: 'SegmentTemplate' });
            override.updateDefendedStreamInfo(unknownRep);
            const result = override.getNextSegmentRequest({}, unknownRep);
            expect(mockParent.getNextSegmentRequest.called).to.be.false; // jshint ignore:line
            expect(result).to.be.null; // jshint ignore:line
        });

        it('with extended manifest loaded but unknown label, isLastSegmentRequested returns false without calling parent', function () {
            defenseController.addExtendedManifest(makeManifest());
            const unknownRep = Object.assign({}, rep, { id: 'unknown_label' });
            override.updateDefendedStreamInfo(unknownRep);
            const result = override.isLastSegmentRequested(unknownRep, NaN);
            expect(mockParent.isLastSegmentRequested.called).to.be.false; // jshint ignore:line
            expect(result).to.be.false; // jshint ignore:line
        });

        it('with extended manifest loaded and known label, defense still works normally', function () {
            defenseController.addExtendedManifest(makeManifest());
            override.updateDefendedStreamInfo(rep);
            const request = override.getInitRequest({}, rep);
            expect(mockParent.getInitRequest.called).to.be.false; // jshint ignore:line
            expect(request).to.exist; // jshint ignore:line
        });
    });

    // Data-only streams (self-initialized)

    describe('Data-only streams (self-initialized)', function () {
        const dataOnlyManifest = {
            start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
            streams: [{
                label: 'rep0',
                data: [
                    { index: 0, buffer: false }, // cycle 0, non-padding
                    { index: 1, buffer: true }, // cycle 1, last non-padding, maxNoPad = 1
                    { index: 2, padding: true }, // cycle 2, trailing padding
                ]
            }]
        };

        beforeEach(function () {
            defenseController.addExtendedManifest(dataOnlyManifest);
            override.updateDefendedStreamInfo(rep);
        });

        it('getRemainingInitCycles() returns 0', function () {
            expect(override.getRemainingInitCycles()).to.equal(0);
        });

        it('getInitRequest() returns null without calling parent', function () {
            const result = override.getInitRequest({}, rep);
            expect(mockParent.getInitRequest.called).to.be.false; // jshint ignore:line
            expect(result).to.be.null; // jshint ignore:line
        });

        it('getNextSegmentRequest() returns a request object normally', function () {
            const result = override.getNextSegmentRequest({}, rep);
            expect(mockParent.getNextSegmentRequest.called).to.be.false; // jshint ignore:line
            expect(result).to.exist; // jshint ignore:line
        });

        it('isLastSegmentRequested() returns false while cycles remain', function () {
            override.getNextSegmentRequest({}, rep); // cycle 0
            expect(override.isLastSegmentRequested(rep, NaN)).to.be.false; // jshint ignore:line
        });

        it('isLastSegmentRequested() returns true after all cycles consumed', function () {
            override.getNextSegmentRequest({}, rep); // cycle 0
            override.getNextSegmentRequest({}, rep); // cycle 1
            override.getNextSegmentRequest({}, rep); // cycle 2 (padding)
            expect(override.isLastSegmentRequested(rep, NaN)).to.be.true; // jshint ignore:line
        });
    });

    // Init-only streams (non-fragmented text)

    describe('Init-only streams (non-fragmented text)', function () {
        const initOnlyManifest = {
            start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
            streams: [{
                label: 'rep0',
                init: [{ range: '0-499' }, { range: '500-999', buffer: true }],
                data: []
            }]
        };

        beforeEach(function () {
            defenseController.addExtendedManifest(initOnlyManifest);
            override.updateDefendedStreamInfo(rep);
        });

        it('getInitRequest() advances through init cycles normally', function () {
            const r1 = override.getInitRequest({}, rep);
            expect(r1).to.exist; // jshint ignore:line
            expect(r1.full).to.be.false; // jshint ignore:line
            const r2 = override.getInitRequest({}, rep);
            expect(r2).to.exist; // jshint ignore:line
            expect(r2.full).to.be.true; // jshint ignore:line
        });

        it('getNextSegmentRequest() returns null without calling parent', function () {
            const result = override.getNextSegmentRequest({}, rep);
            expect(mockParent.getNextSegmentRequest.called).to.be.false; // jshint ignore:line
            expect(result).to.be.null; // jshint ignore:line
        });

        it('isLastSegmentRequested() returns false before getNextSegmentRequest() is called', function () {
            const result = override.isLastSegmentRequested(rep, NaN);
            expect(result).to.be.false; // jshint ignore:line
        });

        it('isLastSegmentRequested() returns true after getNextSegmentRequest() sets mediaHasFinished', function () {
            override.getNextSegmentRequest({}, rep);
            const result = override.isLastSegmentRequested(rep, NaN);
            expect(result).to.be.true; // jshint ignore:line
        });
    });

    // Audio streams

    describe('Audio streams', function () {
        function makeAudioRep() {
            return Object.assign({}, makeRepresentation(), {
                mediaInfo: { type: 'audio', streamInfo: { id: 'stream-1' } }
            });
        }

        it('defended audio stream: getNextSegmentRequest() returns cycle request without calling parent', function () {
            defenseController.addExtendedManifest(makeManifest());
            const audioRep = makeAudioRep();
            override.updateDefendedStreamInfo(audioRep);
            const request = override.getNextSegmentRequest({}, audioRep);
            expect(mockParent.getNextSegmentRequest.called).to.be.false; // jshint ignore:line
            expect(request).to.exist; // jshint ignore:line
            expect(request.index).to.equal(0);
        });

        it('defended audio stream: isLastSegmentRequested() returns false while cycles remain', function () {
            defenseController.addExtendedManifest(makeManifest());
            const audioRep = makeAudioRep();
            override.updateDefendedStreamInfo(audioRep);
            override.getNextSegmentRequest({}, audioRep); // cycle 0
            expect(override.isLastSegmentRequested(audioRep, NaN)).to.be.false; // jshint ignore:line
        });

        it('defended audio stream: isLastSegmentRequested() returns true after all cycles consumed', function () {
            defenseController.addExtendedManifest(makeManifest());
            const audioRep = makeAudioRep();
            override.updateDefendedStreamInfo(audioRep);
            override.getNextSegmentRequest({}, audioRep); // cycle 0
            override.getNextSegmentRequest({}, audioRep); // cycle 1
            override.getNextSegmentRequest({}, audioRep); // cycle 2 (padding)
            expect(override.isLastSegmentRequested(audioRep, NaN)).to.be.true; // jshint ignore:line
        });

        it('defended audio stream: getInitRequest() returns cycle request without calling parent', function () {
            defenseController.addExtendedManifest(makeManifest());
            const audioRep = makeAudioRep();
            override.updateDefendedStreamInfo(audioRep);
            const request = override.getInitRequest({}, audioRep);
            expect(mockParent.getInitRequest.called).to.be.false; // jshint ignore:line
            expect(request).to.exist; // jshint ignore:line
        });

        it('defended audio stream: getSegmentRequestForTime() returns cycle request without calling parent', function () {
            defenseController.addExtendedManifest(makeManifest());
            const audioRep = makeAudioRep();
            override.updateDefendedStreamInfo(audioRep);
            segmentsController.getSegmentByTime.callsFake((r, time) => makeSegment(r, Math.floor(time / 4)));
            const request = override.getSegmentRequestForTime({}, audioRep, 4);
            expect(mockParent.getSegmentRequestForTime.called).to.be.false; // jshint ignore:line
            expect(request).to.exist; // jshint ignore:line
            // Segment 1's burst also carries segment 0, fetched as padding.
            expect([request.index, request.padding]).to.deep.equal([0, true]);
            expect(override.getNextSegmentRequest({}, audioRep).index).to.equal(1);
        });

        it('audio stream with no defended stream info (no extended manifest loaded): getNextSegmentRequest() delegates to parent', function () {
            // No manifest in defenseController, updateDefendedStreamInfo returns false, fallback
            const settings = Settings(context).getInstance();
            settings.update({ dodge: { strictMode: false } });
            const audioRep = makeAudioRep();
            override.updateDefendedStreamInfo(audioRep);
            const result = override.getNextSegmentRequest({}, audioRep);
            expect(mockParent.getNextSegmentRequest.calledOnce).to.be.true; // jshint ignore:line
            expect(result).to.deep.equal({ parentNext: true });
            settings.update({ dodge: { strictMode: 'representation' } });
        });

        it('audio stream with no defended stream info (no extended manifest loaded): getInitRequest() delegates to parent', function () {
            const settings = Settings(context).getInstance();
            settings.update({ dodge: { strictMode: false } });
            const audioRep = makeAudioRep();
            override.updateDefendedStreamInfo(audioRep);
            const result = override.getInitRequest({}, audioRep);
            expect(mockParent.getInitRequest.calledOnce).to.be.true; // jshint ignore:line
            expect(result).to.deep.equal({ parentInit: true });
            settings.update({ dodge: { strictMode: 'representation' } });
        });
    });

    // Fragmented text streams

    describe('Fragmented text streams', function () {
        function makeFragmentedTextRep() {
            return Object.assign({}, makeRepresentation(), {
                mediaInfo: { type: 'text', streamInfo: { id: 'stream-1' } }
            });
        }

        const fragmentedTextManifest = {
            start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
            streams: [{
                label: 'rep0',
                init: [{ range: '0-855' }, { range: '856-1711', buffer: true }],
                data: [
                    { index: 0, buffer: false },
                    { index: 1, buffer: true },
                    { index: 2, padding: true },
                ]
            }]
        };

        it('defended fragmented text stream: getNextSegmentRequest() returns cycle request without calling parent', function () {
            defenseController.addExtendedManifest(fragmentedTextManifest);
            const textRep = makeFragmentedTextRep();
            override.updateDefendedStreamInfo(textRep);
            const request = override.getNextSegmentRequest({}, textRep);
            expect(mockParent.getNextSegmentRequest.called).to.be.false; // jshint ignore:line
            expect(request).to.exist; // jshint ignore:line
        });

        it('defended fragmented text stream: isLastSegmentRequested() returns false while cycles remain', function () {
            defenseController.addExtendedManifest(fragmentedTextManifest);
            const textRep = makeFragmentedTextRep();
            override.updateDefendedStreamInfo(textRep);
            override.getNextSegmentRequest({}, textRep); // cycle 0
            expect(override.isLastSegmentRequested(textRep, NaN)).to.be.false; // jshint ignore:line
        });

        it('defended fragmented text stream: isLastSegmentRequested() returns true after all cycles consumed', function () {
            defenseController.addExtendedManifest(fragmentedTextManifest);
            const textRep = makeFragmentedTextRep();
            override.updateDefendedStreamInfo(textRep);
            override.getNextSegmentRequest({}, textRep); // cycle 0
            override.getNextSegmentRequest({}, textRep); // cycle 1
            override.getNextSegmentRequest({}, textRep); // cycle 2 (padding)
            expect(override.isLastSegmentRequested(textRep, NaN)).to.be.true; // jshint ignore:line
        });

        it('defended fragmented text stream: getInitRequest() returns cycle request without calling parent', function () {
            defenseController.addExtendedManifest(fragmentedTextManifest);
            const textRep = makeFragmentedTextRep();
            override.updateDefendedStreamInfo(textRep);
            const request = override.getInitRequest({}, textRep);
            expect(mockParent.getInitRequest.called).to.be.false; // jshint ignore:line
            expect(request).to.exist; // jshint ignore:line
        });

        it('defended fragmented text stream: getSegmentRequestForTime() returns cycle request without calling parent', function () {
            defenseController.addExtendedManifest(fragmentedTextManifest);
            const textRep = makeFragmentedTextRep();
            override.updateDefendedStreamInfo(textRep);
            segmentsController.getSegmentByTime.callsFake((r, time) => makeSegment(r, Math.floor(time / 4)));
            const request = override.getSegmentRequestForTime({}, textRep, 4);
            expect(mockParent.getSegmentRequestForTime.called).to.be.false; // jshint ignore:line
            expect(request).to.exist; // jshint ignore:line
            // Segment 1's burst also carries segment 0, fetched as padding.
            expect([request.index, request.padding]).to.deep.equal([0, true]);
            expect(override.getNextSegmentRequest({}, textRep).index).to.equal(1);
        });

        it('fragmented text stream with no defended stream info (no extended manifest): getNextSegmentRequest() delegates to parent', function () {
            const settings = Settings(context).getInstance();
            settings.update({ dodge: { strictMode: false } });
            const textRep = makeFragmentedTextRep();
            override.updateDefendedStreamInfo(textRep);
            const result = override.getNextSegmentRequest({}, textRep);
            expect(mockParent.getNextSegmentRequest.calledOnce).to.be.true; // jshint ignore:line
            expect(result).to.deep.equal({ parentNext: true });
            settings.update({ dodge: { strictMode: 'representation' } });
        });

        it('fragmented text stream with no defended stream info (no extended manifest): getInitRequest() delegates to parent', function () {
            const settings = Settings(context).getInstance();
            settings.update({ dodge: { strictMode: false } });
            const textRep = makeFragmentedTextRep();
            override.updateDefendedStreamInfo(textRep);
            const result = override.getInitRequest({}, textRep);
            expect(mockParent.getInitRequest.calledOnce).to.be.true; // jshint ignore:line
            expect(result).to.deep.equal({ parentInit: true });
            settings.update({ dodge: { strictMode: 'representation' } });
        });
    });

    // Muxed audio/video streams

    describe('Muxed audio/video streams', function () {
        function makeMuxedRep() {
            return Object.assign({}, makeRepresentation(), {
                mediaInfo: { type: 'muxed', streamInfo: { id: 'stream-1' } }
            });
        }

        it('defended muxed stream: getNextSegmentRequest() returns cycle request without calling parent', function () {
            defenseController.addExtendedManifest(makeManifest());
            const muxedRep = makeMuxedRep();
            override.updateDefendedStreamInfo(muxedRep);
            const request = override.getNextSegmentRequest({}, muxedRep);
            expect(mockParent.getNextSegmentRequest.called).to.be.false; // jshint ignore:line
            expect(request).to.exist; // jshint ignore:line
            expect(request.index).to.equal(0);
        });

        it('defended muxed stream: getInitRequest() returns cycle request without calling parent', function () {
            defenseController.addExtendedManifest(makeManifest());
            const muxedRep = makeMuxedRep();
            override.updateDefendedStreamInfo(muxedRep);
            const request = override.getInitRequest({}, muxedRep);
            expect(mockParent.getInitRequest.called).to.be.false; // jshint ignore:line
            expect(request).to.exist; // jshint ignore:line
        });
    });

    // getNextSegmentRequestIdempotent during defended playback

    describe('getNextSegmentRequestIdempotent during defended playback', function () {

        // mockParent.getNextSegmentRequestIdempotent is set up in the outer beforeEach.

        it('with no defended stream, delegates to parent', function () {
            // No manifest loaded; updateDefendedStreamInfo was not called.
            const result = override.getNextSegmentRequestIdempotent({}, rep);
            expect(mockParent.getNextSegmentRequestIdempotent.calledOnce).to.be.true; // jshint ignore:line
            expect(result).to.deep.equal({ idempotent: true });
        });

        it('with defended stream, returns null to suppress CMCD nor/nrr leak', function () {
            defenseController.addExtendedManifest(makeManifest());
            override.updateDefendedStreamInfo(rep);
            override.getNextSegmentRequest({}, rep); // cycle 0

            const result = override.getNextSegmentRequestIdempotent({}, rep);
            expect(mockParent.getNextSegmentRequestIdempotent.called).to.be.false; // jshint ignore:line
            expect(result).to.be.null; // jshint ignore:line
        });

        it('with defended stream, returns null consistently across multiple calls', function () {
            defenseController.addExtendedManifest(makeManifest());
            override.updateDefendedStreamInfo(rep);
            override.getNextSegmentRequest({}, rep); // cycle 0

            for (let i = 0; i < 5; i++) {
                expect(override.getNextSegmentRequestIdempotent({}, rep)).to.be.null; // jshint ignore:line
            }
            expect(mockParent.getNextSegmentRequestIdempotent.called).to.be.false; // jshint ignore:line
        });

        it('transitions from defended to undefended after reset restore parent delegation', function () {
            const settings = Settings(context).getInstance();
            settings.update({ dodge: { strictMode: false } });

            defenseController.addExtendedManifest(makeManifest());
            override.updateDefendedStreamInfo(rep);
            override.getNextSegmentRequest({}, rep);
            expect(override.getNextSegmentRequestIdempotent({}, rep)).to.be.null; // jshint ignore:line

            override.reset();
            const result = override.getNextSegmentRequestIdempotent({}, rep);
            expect(mockParent.getNextSegmentRequestIdempotent.calledOnce).to.be.true; // jshint ignore:line
            expect(result).to.deep.equal({ idempotent: true });

            settings.update({ dodge: { strictMode: 'representation' } });
        });
    });

    // getSegmentRequestForTime during trailing phase

    describe('getSegmentRequestForTime during trailing phase', function () {
        let trailingOverride, timeSinceStreamEndStub, streamEndTimeStub;

        beforeEach(function () {
            timeSinceStreamEndStub = sinon.stub().returns(1); // stream has ended
            streamEndTimeStub = sinon.stub().returns(100);

            trailingOverride = DodgeDashHandlerOverride.call(
                { context, parent: mockParent, factory: {} },
                {
                    eventBus,
                    adapter: { getVoRepresentations: sinon.stub().returns([]) },
                    debug: Debug(context).getInstance(),
                    settings: Settings(context).getInstance(),
                    urlUtils: URLUtils(context).getInstance(),
                    segmentsController: {
                        getSegmentByIndex: sinon.stub().callsFake((r, idx) => makeSegment(r, idx)),
                        getSegmentByTime: sinon.stub().callsFake((r, time) => makeSegment(r, Math.floor(time / 4))),
                    },
                    baseURLController: objectsHelper.getDummyBaseURLController(),
                    timelineConverter: objectsHelper.getDummyTimelineConverter(),
                    playbackController: {
                        getTimeSinceStreamEnd: timeSinceStreamEndStub,
                        getStreamEndTime: streamEndTimeStub,
                    },
                }
            );

            defenseController.addExtendedManifest(makeManifest());
            trailingOverride.updateDefendedStreamInfo(rep);

            // Advance to trailing: maxNoPad = 1, consume cycles 0 and 1.
            trailingOverride.getNextSegmentRequest({}, rep); // cycle 0, lastCycleIndex = 0
            trailingOverride.getNextSegmentRequest({}, rep); // cycle 1, lastCycleIndex = 1 = maxNoPad, trailing
        });

        it('a seek to the stream end after every cycle was requested returns null, not a replay', function () {
            trailingOverride.getNextSegmentRequest({}, rep); // cycle 2, the last one
            timeSinceStreamEndStub.returns(0);
            streamEndTimeStub.returns(8);
            trailingOverride.updateDefendedStreamInfo(rep);
            // segment 1, within one segment of the end at 8
            const request = trailingOverride.getSegmentRequestForTime({}, rep, 7);
            expect(request).to.be.null; // jshint ignore:line
            expect(mockParent.getSegmentRequestForTime.called).to.be.false; // jshint ignore:line
        });

        it('seek near stream end during trailing returns next padding cycle, not vanilla parent request', function () {
            // timeSinceStreamEnd > 0 AND streamEndTime(100) - time(97) = 3 < segmentDuration(4)
            // routes to getNextSegmentRequest, which advances to cycle 2 (padding)
            const request = trailingOverride.getSegmentRequestForTime({}, rep, 97);
            expect(request).to.exist; // jshint ignore:line
            expect(request.padding).to.be.true; // jshint ignore:line
            expect(mockParent.getSegmentRequestForTime.called).to.be.false; // jshint ignore:line
        });
    });

    // END-10, END-13: dash.js marks playback ended where the element waits within smallGapLimit of the stream's end,
    // and a seek into the next period has the element wait at its target while the period before is still the active
    // one, so the mark is set there and stays until the element plays.
    describe('getSegmentRequestForTime in a stream that has requested nothing yet', function () {
        it('resumes at its target, where dash.js has marked playback ended', function () {
            defenseController.addExtendedManifest({
                start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
                streams: [{ label: 'rep0', init: [{ buffer: true }],
                    data: [{ index: 0, buffer: true }, { index: 1, buffer: true }, { index: 2, buffer: true }] }]
            });
            const fresh = DodgeDashHandlerOverride.call(
                { context, parent: mockParent, factory: {} },
                {
                    adapter, eventBus, events: Events,
                    debug: Debug(context).getInstance(),
                    settings: Settings(context).getInstance(),
                    urlUtils: URLUtils(context).getInstance(),
                    segmentsController: {
                        getSegmentByIndex: sinon.stub().callsFake((r, idx) => makeSegment(r, idx)),
                        getSegmentByTime: sinon.stub().callsFake((r, time) => makeSegment(r, Math.floor(time / 4)))
                    },
                    baseURLController: objectsHelper.getDummyBaseURLController(),
                    timelineConverter: objectsHelper.getDummyTimelineConverter(),
                    playbackController: {
                        getTimeSinceStreamEnd: sinon.stub().returns(1),
                        getStreamEndTime: sinon.stub().returns(12),
                        getTime: sinon.stub().returns(9)
                    }
                }
            );
            fresh.updateDefendedStreamInfo(rep);
            fresh.getInitRequest({}, rep);
            expect(fresh.getSegmentRequestForTime({}, rep, 9).index).to.equal(2);
        });
    });

    // getLastSegment during defended playback

    describe('getLastSegment during defended playback', function () {

        it('before any cycles consumed, returns null', function () {
            defenseController.addExtendedManifest(makeManifest());
            override.updateDefendedStreamInfo(rep);
            expect(override.getLastSegment()).to.be.null; // jshint ignore:line
        });

        it('after non-padding cycle, returns that cycle\'s segment', function () {
            defenseController.addExtendedManifest(makeManifest());
            override.updateDefendedStreamInfo(rep);
            override.getNextSegmentRequest({}, rep); // cycle 0, non-padding, index 0
            const segment = override.getLastSegment();
            expect(segment).to.exist; // jshint ignore:line
            expect(segment.index).to.equal(0);
        });

        it('after padding cycle, returns the last non-padding segment', function () {
            defenseController.addExtendedManifest(makeManifest());
            override.updateDefendedStreamInfo(rep);
            override.getNextSegmentRequest({}, rep); // cycle 0, non-padding, index 0
            override.getNextSegmentRequest({}, rep); // cycle 1, non-padding, index 1
            override.getNextSegmentRequest({}, rep); // cycle 2, padding, index 2
            const segment = override.getLastSegment();
            expect(segment).to.exist; // jshint ignore:line
            expect(segment.index).to.equal(1); // padding cycles don't update lastSegment
        });
    });

    // Multi-period support

    describe('Multi-period support', function () {

        it('updateDefendedStreamInfo resolves correct stream for each period', function () {
            const manifest = {
                start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
                streams: [
                    { label: 'rep0', period: 0, init: [{}], data: [{ index: 0, buffer: true }] },
                    { label: 'rep0', period: 1, init: [{}], data: [{ index: 5, buffer: true }] },
                ]
            };
            defenseController.addExtendedManifest(manifest);

            // Period 0 representation.
            const repP0 = makeRepresentation();
            repP0.adaptation.period.index = 0;
            override.updateDefendedStreamInfo(repP0);
            const r0 = override.getNextSegmentRequest({}, repP0);
            expect(r0).to.exist; // jshint ignore:line
            expect(r0.index).to.equal(0); // from period 0 stream data

            // Period 1 representation (same label, different period).
            // In dash.js, each period gets its own DashHandler instance;
            // simulate by resetting cycle state.
            override.reset();
            const repP1 = makeRepresentation();
            repP1.adaptation.period.index = 1;
            override.updateDefendedStreamInfo(repP1);
            const r1 = override.getNextSegmentRequest({}, repP1);
            expect(r1).to.exist; // jshint ignore:line
            expect(r1.index).to.equal(5); // from period 1 stream data
        });

        it('updateDefendedStreamInfo returns false for unmatched period', function () {
            const manifest = {
                start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
                streams: [
                    { label: 'rep0', period: 0, init: [{}], data: [{ index: 0, buffer: true }] },
                ]
            };
            defenseController.addExtendedManifest(manifest);

            const repP5 = makeRepresentation();
            repP5.adaptation.period.index = 5;
            const result = override.updateDefendedStreamInfo(repP5);
            expect(result).to.be.false; // jshint ignore:line
        });

        it('stream without period field matches any period', function () {
            defenseController.addExtendedManifest(makeManifest()); // no period field
            const repP3 = makeRepresentation();
            repP3.adaptation.period.index = 3;
            const result = override.updateDefendedStreamInfo(repP3);
            expect(result).to.be.true; // jshint ignore:line
        });
    });

    // ABR home representation switch: restart the init sequence, resume the data one

    describe('ABR home representation switch', function () {

        // Two representations of the same content. Each stream entry owns its
        // cycle array, so a counter cannot simply carry over between them.
        function addTwoRepresentations(highData) {
            defenseController.addExtendedManifest({
                start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
                streams: [
                    {
                        label: 'rep_low',
                        init: [{ buffer: false }, { buffer: true }],
                        data: [{ index: 0, buffer: true }, { index: 1, buffer: true }, { index: 2, buffer: true }]
                    },
                    {
                        label: 'rep_high',
                        init: [{ buffer: false }, { buffer: true }],
                        data: highData ||
                            [{ index: 0, buffer: true }, { index: 1, buffer: true }, { index: 2, buffer: true }]
                    }
                ]
            });
        }

        function representationFor(label) {
            const representation = makeRepresentation();
            representation.id = label;
            return representation;
        }

        // Run rep_low through its init cycles and up to the given segment
        // index, so the switch happens from a known point in the defense.
        function playLowThrough(repLow, segmentIndex) {
            override.updateDefendedStreamInfo(repLow);
            override.getInitRequest({}, repLow);
            override.getInitRequest({}, repLow);
            for (let i = 0; i <= segmentIndex; i++) {
                override.getNextSegmentRequest({}, repLow);
            }
        }

        it('preserves cycle counters across same-label re-queries', function () {
            defenseController.addExtendedManifest({
                start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
                streams: [{ label: 'rep0', init: [{ buffer: true }], data: [{ index: 0, buffer: true }, { index: 1, buffer: true }] }]
            });
            const rep = makeRepresentation();
            override.updateDefendedStreamInfo(rep);
            override.getNextSegmentRequest({}, rep); // lastCycleIndex -> 0

            override.updateDefendedStreamInfo(rep); // same label, no reset
            const next = override.getNextSegmentRequest({}, rep);
            expect(next.index).to.equal(1); // advances, does not restart
        });

        it('resumes the data sequence at the cycle for the last segment index requested', function () {
            addTwoRepresentations();
            const repLow = representationFor('rep_low');
            playLowThrough(repLow, 1);

            const repHigh = representationFor('rep_high');
            override.updateDefendedStreamInfo(repHigh);
            const next = override.getNextSegmentRequest({}, repHigh);
            expect(next.index).to.equal(1); // resumes, does not restart the video at 0
            expect(next.representation.id).to.equal('rep_high');
        });

        it('resumes at the start of the burst releasing that segment index, padding cycles included', function () {
            addTwoRepresentations([
                { index: 0, buffer: true },
                { index: 1, padding: true },
                { index: 1, buffer: true },
                { index: 2, buffer: true }
            ]);
            const repLow = representationFor('rep_low');
            playLowThrough(repLow, 1);

            const repHigh = representationFor('rep_high');
            override.updateDefendedStreamInfo(repHigh);
            const first = override.getNextSegmentRequest({}, repHigh);
            expect([first.index, first.padding]).to.deep.equal([1, true]);
            const second = override.getNextSegmentRequest({}, repHigh);
            expect([second.index, second.padding]).to.deep.equal([1, false]);
        });

        it('resumes at the start of the window holding that segment index', function () {
            addTwoRepresentations([
                { index: 0, buffer: true },
                { index: 2 },
                { index: 1 },
                { index: 2, buffer: true }
            ]);
            const repLow = representationFor('rep_low');
            playLowThrough(repLow, 1);

            const repHigh = representationFor('rep_high');
            override.updateDefendedStreamInfo(repHigh);
            const order = [];
            for (let i = 0; i < 3; i++) {
                order.push(override.getNextSegmentRequest({}, repHigh).index);
            }
            expect(order).to.deep.equal([2, 1, 2]);
        });

        const LOOKAHEAD = [
            { index: 0 }, { index: 1 }, { index: 0, buffer: [0] },
            { index: 2 }, { index: 1, buffer: [1] },
            { index: 3 }, { index: 2, buffer: [2] },
            { index: 3, buffer: [3] }
        ];

        function addLookahead(highData) {
            defenseController.addExtendedManifest({
                start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
                streams: [
                    { label: 'rep_low', init: [{ buffer: true }], data: LOOKAHEAD },
                    { label: 'rep_high', init: [{ buffer: true }], data: highData || LOOKAHEAD }
                ]
            });
        }

        function playLowCycles(repLow, n) {
            override.updateDefendedStreamInfo(repLow);
            override.getInitRequest({}, repLow);
            for (let i = 0; i < n; i++) {
                override.getNextSegmentRequest({}, repLow);
            }
        }

        // The switch guard prices a switch from what it would resume for (SW-8): one made before
        // the cursor has passed the release of the last resume's floor resumes for that floor. A seek
        // that keeps the buffer leaves the plan where it was, and the floor with it (SW-3).
        it('getSwitchFloor is the floor the last resume was made for, until a seek that clears the buffer', function () {
            addLookahead();
            const repLow = representationFor('rep_low');
            playLowCycles(repLow, 4);
            expect(override.getSwitchFloor()).to.equal(-Infinity);
            const repHigh = representationFor('rep_high');
            override.updateDefendedStreamInfo(repHigh);
            expect(override.getSwitchFloor()).to.equal(1);
            eventBus.trigger(MediaPlayerEvents.PLAYBACK_SEEKING, { seekTime: 6 });
            expect(override.getSwitchFloor()).to.equal(1);
            override.restartInitCycles(repHigh, true, 0);
            eventBus.trigger(MediaPlayerEvents.PLAYBACK_SEEKING, { seekTime: 0 });
            expect(override.getSwitchFloor()).to.equal(-Infinity);
        });

        it('resumes a carry-forward plan at the start of the group holding the earliest piece it needs, older segments as padding', function () {
            addLookahead();
            const repLow = representationFor('rep_low');
            // Through cycle 3 (segment 2's early piece): segment 0 is released,
            // segment 1 is not, though the last real cycle named segment 2.
            playLowCycles(repLow, 4);

            const repHigh = representationFor('rep_high');
            override.updateDefendedStreamInfo(repHigh);
            const got = [];
            for (let r = override.getNextSegmentRequest({}, repHigh); r;
                r = override.getNextSegmentRequest({}, repHigh)) {
                got.push([r.index, r.padding]);
            }
            // Segment 1's earliest piece is cycle 1, in the group that starts at
            // cycle 0: every cycle from there, segment 0's as padding.
            expect(got).to.deep.equal(
                [[0, true], [1, false], [0, true], [2, false], [1, false], [3, false], [2, false], [3, false]]);
        });

        // SW-5: a segment the outgoing representation has whole but not released is queued, and the switch drops it,
        // so the new plan fetches it for real, though a later segment's piece was requested after it: needed from the
        // lowest segment queued, in every member alike.
        it('fetches a segment the outgoing representation queued for real, below a later segment requested', function () {
            const queued = [
                { index: 0 }, { index: 1 }, { index: 0, buffer: [0] },
                { index: 2 }, { index: 2, buffer: [1, 2] },
                { index: 3, buffer: [3] }
            ];
            defenseController.addExtendedManifest({
                start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
                streams: [
                    { label: 'rep_low', init: [{ buffer: true }], data: queued },
                    { label: 'rep_high', init: [{ buffer: true }], data: queued }
                ]
            });
            const repLow = representationFor('rep_low');
            playLowCycles(repLow, 4); // through cycle 3: segment 0 released, 1 whole and queued, 2 begun
            context._dodgeHandler = dodgeHandlerMock({ getLastCompletedCycle: () => 3, getLowestQueuedIndex: () => 1 });
            try {
                const repHigh = representationFor('rep_high');
                override.updateDefendedStreamInfo(repHigh);
                const got = [];
                for (let r = override.getNextSegmentRequest({}, repHigh); r;
                    r = override.getNextSegmentRequest({}, repHigh)) {
                    got.push([r.index, r.padding]);
                }
                expect(got).to.deep.equal([[0, true], [1, false], [0, true], [2, false], [2, false], [3, false]]);
            } finally {
                context._dodgeHandler = undefined;
            }
        });

        it('fetches an older segment\'s cycles as padding, its buffer directive included', function () {
            // A window of two whose buffer directives is on a piece of segment 0. A seek
            // to segment 1 starts the window over and fetches segment 0 as padding.
            addLookahead([
                { index: 1 }, { index: 0 }, { index: 0, full: true, buffer: [0, 1] },
                { index: 2, buffer: [2] }
            ]);
            const repHigh = representationFor('rep_high');
            override.updateDefendedStreamInfo(repHigh);
            override.getInitRequest({}, repHigh);
            segmentsController.getSegmentByTime.callsFake((r, time) => makeSegment(r, Math.floor(time / 4)));
            const first = override.getSegmentRequestForTime({}, repHigh, 4); // segment 1
            const got = [[first.index, first.padding, first.full, first.buffer]];
            for (let r = override.getNextSegmentRequest({}, repHigh); r;
                r = override.getNextSegmentRequest({}, repHigh)) {
                got.push([r.index, r.padding, r.full, r.buffer]);
            }
            // `full` is the registry's: each segment's last real cycle assembles it.
            expect(got).to.deep.equal([
                [1, false, true, false],
                [0, true, false, false],
                [0, true, false, [0, 1]],
                [2, false, true, [2]]
            ]);
        });

        it('marks the cycles of a segment the player already has as demoted, and the one that completes it (SW-7)', function () {
            addLookahead([
                { index: 1 }, { index: 0 }, { index: 0, full: true, buffer: [0, 1] },
                { index: 2, buffer: [2] }
            ]);
            const repHigh = representationFor('rep_high');
            override.updateDefendedStreamInfo(repHigh);
            override.getInitRequest({}, repHigh);
            segmentsController.getSegmentByTime.callsFake((r, time) => makeSegment(r, Math.floor(time / 4)));
            const first = override.getSegmentRequestForTime({}, repHigh, 4);
            const got = [[first.index, !!first.demoted, !!first.demotedFull]];
            for (let r = override.getNextSegmentRequest({}, repHigh); r;
                r = override.getNextSegmentRequest({}, repHigh)) {
                got.push([r.index, !!r.demoted, !!r.demotedFull]);
            }
            expect(got).to.deep.equal([[1, false, false], [0, true, false], [0, true, true], [2, false, false]]);
        });

        it('a seek resumes a carry-forward plan at the start of the group holding the segment\'s earliest piece', function () {
            addLookahead();
            const repHigh = representationFor('rep_high');
            override.updateDefendedStreamInfo(repHigh);
            override.getInitRequest({}, repHigh);
            segmentsController.getSegmentByTime.callsFake((r, time) => makeSegment(r, Math.floor(time / 4)));
            const first = override.getSegmentRequestForTime({}, repHigh, 8); // segment 2
            const got = [first.index];
            for (let r = override.getNextSegmentRequest({}, repHigh); r;
                r = override.getNextSegmentRequest({}, repHigh)) {
                got.push(r.index);
            }
            // Segment 2's earliest piece is cycle 3, whose group starts there;
            // segment 1 (cycle 4) is fetched as padding rather than skipped.
            expect(got).to.deep.equal([2, 1, 3, 2, 3]);
        });

        // Two members of an anonymity set: the same request sizes in the same
        // order and the same buffer directives, with real and padding requests in
        // different places within each group.
        const MEMBER_A = [
            { index: 0 }, { index: 0 }, { index: 0, buffer: [0] },
            { index: 5, padding: true }, { index: 1 }, { index: 1, buffer: [1] },
            { index: 2 }, { index: 2, padding: true }, { index: 2, buffer: [2] },
            { index: 3, buffer: [3] }
        ];
        const MEMBER_B = [
            { index: 0 }, { index: 0 }, { index: 0, buffer: [0] },
            { index: 1 }, { index: 7, padding: true }, { index: 1, buffer: [1] },
            { index: 2 }, { index: 2 }, { index: 2, buffer: [2] },
            { index: 3, buffer: [3] }
        ];

        function membersAfter(resume) {
            const out = [];
            for (const member of [MEMBER_A, MEMBER_B]) {
                defenseController.reset();
                defenseController.addExtendedManifest({
                    start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
                    streams: [
                        { label: 'rep_low', init: [{ buffer: true }], data: member },
                        { label: 'rep_high', init: [{ buffer: true }], data: member }
                    ]
                });
                override.reset();
                const sent = [];
                for (let r = resume(); r; r = override.getNextSegmentRequest({}, representationFor('rep_high'))) {
                    sent.push(JSON.stringify(r.buffer));
                }
                out.push(sent);
            }
            return out;
        }

        it('two members of a set send the same requests after a seek', function () {
            segmentsController.getSegmentByTime.callsFake((r, time) => makeSegment(r, Math.floor(time / 4)));
            for (const t of [0, 4, 8, 12]) {
                const [a, b] = membersAfter(() => {
                    const repHigh = representationFor('rep_high');
                    override.updateDefendedStreamInfo(repHigh);
                    override.getInitRequest({}, repHigh);
                    return override.getSegmentRequestForTime({}, repHigh, t);
                });
                expect(a, 'seek to ' + t).to.deep.equal(b);
            }
        });

        it('two members of a set send the same requests after a representation switch', function () {
            for (const n of [1, 3, 4, 6, 8]) {
                const [a, b] = membersAfter(() => {
                    const repLow = representationFor('rep_low');
                    playLowCycles(repLow, n);
                    const repHigh = representationFor('rep_high');
                    override.updateDefendedStreamInfo(repHigh);
                    return override.getNextSegmentRequest({}, repHigh);
                });
                expect(a, 'switch after ' + n + ' cycles').to.deep.equal(b);
            }
        });

        // In a progressive stream, the buffer directive releasing the segment can
        // be in a batch the generator has not appended. The resume point is not
        // known until it is, so the handler waits rather than guessing one.
        it('waits for the next batch when a progressive stream has no cycle of the segment yet', function () {
            defenseController.addExtendedManifest({
                start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
                streams: [
                    { label: 'rep_low', init: [{ buffer: true }], data: LOOKAHEAD },
                    { label: 'rep_high', init: [{ buffer: true }], progressive: true,
                        data: [{ index: 0 }, { index: 0, buffer: [0] }] }
                ]
            });
            const repLow = representationFor('rep_low');
            playLowCycles(repLow, 4); // segment 1 not yet released
            const repHigh = representationFor('rep_high');
            override.updateDefendedStreamInfo(repHigh);
            expect(override.getNextSegmentRequest({}, repHigh)).to.be.null; // jshint ignore:line
            expect(defenseController.appendDataCycles('rep_high', null, [{ index: 1 }, { index: 1, buffer: [1] }])).to.be.true; // jshint ignore:line
            const first = override.getNextSegmentRequest({}, repHigh);
            expect([first.index, first.padding]).to.deep.equal([1, false]);
        });

        // With prefetchBursts the resume goes back a burst, here to the stream's first cycle, which once the batch is in
        // starts the refetch like any other resume point: segment 0's pieces as padding, then segment 1's.
        it('resumes at the stream\'s first cycle once the next batch brings it within reach', function () {
            defenseController.addExtendedManifest({
                start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
                streams: [
                    { label: 'rep_low', init: [{ buffer: true }], data: LOOKAHEAD },
                    { label: 'rep_high', init: [{ buffer: true }], progressive: true, prefetchBursts: 1,
                        data: [{ index: 0 }, { index: 0, buffer: [0] }] }
                ]
            });
            playLowCycles(representationFor('rep_low'), 4);
            const repHigh = representationFor('rep_high');
            override.updateDefendedStreamInfo(repHigh);
            expect(override.getNextSegmentRequest({}, repHigh)).to.be.null; // jshint ignore:line
            defenseController.appendDataCycles('rep_high', null, [{ index: 1 }, { index: 1, buffer: [1] }]);
            const sent = [];
            for (let r = override.getNextSegmentRequest({}, repHigh); r; r = override.getNextSegmentRequest({}, repHigh)) {
                sent.push([r.index, r.padding]);
            }
            expect(sent).to.deep.equal([[0, true], [0, true], [1, false], [1, false]]);
        });

        // A member shorter than its set's longest pads the rest of the session
        // with trailing bursts. A switch there has no segment left to resume
        // for, and restarting the stream would both replay the video and name
        // the member; it resumes by burst count instead, which during content
        // is the same place the segment rule finds.
        const LONG = [
            { index: 0 }, { index: 0, buffer: true }, { index: 1 }, { index: 1, buffer: true },
            { index: 2 }, { index: 2, buffer: true }, { index: 3 }, { index: 3, buffer: true }
        ];
        const SHORT = [
            { index: 0 }, { index: 0, buffer: true }, { index: 1 }, { index: 1, buffer: true },
            { index: 1, padding: true }, { index: 1, padding: true, buffer: true },
            { index: 1, padding: true }, { index: 1, padding: true, buffer: true }
        ];

        it('two members of a set send the same requests after a switch in one member\'s trailing padding', function () {
            for (const n of [1, 3, 4, 5, 6, 7]) {
                const sent = [];
                for (const member of [LONG, SHORT]) {
                    defenseController.reset();
                    defenseController.addExtendedManifest({
                        start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
                        streams: [
                            { label: 'rep_low', init: [{ buffer: true }], data: member },
                            { label: 'rep_high', init: [{ buffer: true }], data: member }
                        ]
                    });
                    override.reset();
                    playLowCycles(representationFor('rep_low'), n);
                    const repHigh = representationFor('rep_high');
                    override.updateDefendedStreamInfo(repHigh);
                    const got = [];
                    for (let r = override.getNextSegmentRequest({}, repHigh); r;
                        r = override.getNextSegmentRequest({}, repHigh)) {
                        got.push(JSON.stringify(r.buffer));
                    }
                    sent.push(got);
                }
                expect(sent[0], 'switch after ' + n + ' cycles').to.deep.equal(sent[1]);
                if (n >= 3) {
                    // Past the first burst: resumed there, not restarted from the top.
                    expect(sent[1].length, 'switch after ' + n + ' cycles').to.be.below(8);
                }
            }
        });

        // ABR switches at a buffer directive's response (SW-2), so the cursor stands past
        // that cycle: the trailing member must count bursts from where the longer one
        // finds its segment, with or without declared prefetching.
        it('two members of a set send the same requests after a switch in one member\'s trailing padding, the response at the cursor in', function () {
            for (const prefetchBursts of [undefined, 1, 2]) {
                for (const n of [4, 5, 6, 7]) {
                    const sent = [];
                    for (const member of [LONG, SHORT]) {
                        defenseController.reset();
                        defenseController.addExtendedManifest({
                            start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
                            streams: ['rep_low', 'rep_high'].map(label => ({ label, init: [{ buffer: true }], data: member, prefetchBursts }))
                        });
                        override.reset();
                        context._dodgeHandler = dodgeHandlerMock({ getLastCompletedCycle: () => n - 1 });
                        playLowCycles(representationFor('rep_low'), n);
                        const repHigh = representationFor('rep_high');
                        override.updateDefendedStreamInfo(repHigh);
                        const got = [];
                        for (let r = override.getNextSegmentRequest({}, repHigh); r;
                            r = override.getNextSegmentRequest({}, repHigh)) {
                            got.push([r.cyclePosition, JSON.stringify(r.buffer)]);
                        }
                        sent.push(got);
                    }
                    context._dodgeHandler = undefined;
                    expect(sent[0], 'prefetch ' + prefetchBursts + ', switch after ' + n + ' cycles').to.deep.equal(sent[1]);
                }
            }
        });

        // After a switch in its trailing padding a member requests no real cycle again, so the
        // segment it last requested is all it has to report the end of its stream by.
        it('a member that switches in its trailing padding reports its last segment requested at the end of the plan', function () {
            for (const member of [LONG, SHORT]) {
                defenseController.reset();
                defenseController.addExtendedManifest({
                    start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
                    streams: ['rep_low', 'rep_high'].map(label => ({ label, init: [{ buffer: true }], data: member }))
                });
                override.reset();
                playLowCycles(representationFor('rep_low'), 6);
                const repHigh = representationFor('rep_high');
                override.updateDefendedStreamInfo(repHigh);
                for (let r = override.getNextSegmentRequest({}, repHigh), n = 0; r && n < 20;
                    r = override.getNextSegmentRequest({}, repHigh), n++) {
                    // drained
                }
                expect(override.isLastSegmentRequested(repHigh, NaN), member === SHORT ? 'short' : 'long').to.be.true; // jshint ignore:line
            }
        });

        // A trailing buffer directive adds a nominal segment to the mock buffer once for the trailing
        // index it releases (END-7). A switch can resume bursts back and request it again,
        // as a longer member's refetch requests segments it has buffered, so each request
        // names its index and the buffer controller credits each index once.
        it('a trailing buffer directive names the trailing index it releases, requested again after a switch as before it', function () {
            defenseController.addExtendedManifest({
                start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
                streams: ['rep_low', 'rep_high'].map(label => ({ label, init: [{ buffer: true }], data: SHORT, prefetchBursts: 1 }))
            });
            context._dodgeHandler = dodgeHandlerMock({ getLastCompletedCycle: () => 5 });
            const repLow = representationFor('rep_low');
            override.updateDefendedStreamInfo(repLow);
            override.getInitRequest({}, repLow);
            const before = [];
            for (let i = 0; i < 6; i++) {
                const r = override.getNextSegmentRequest({}, repLow);
                before.push([r.cyclePosition, r.trailingIndex]);
            }
            const repHigh = representationFor('rep_high');
            override.updateDefendedStreamInfo(repHigh);
            const after = [];
            for (let r = override.getNextSegmentRequest({}, repHigh), n = 0; r && n < 20;
                r = override.getNextSegmentRequest({}, repHigh), n++) {
                after.push([r.cyclePosition, r.trailingIndex]);
            }
            context._dodgeHandler = undefined;
            expect(before).to.deep.equal([[0, -1], [1, -1], [2, -1], [3, -1], [4, -1], [5, 2]]);
            expect(after).to.deep.equal([[4, -1], [5, 2], [6, -1], [7, 3]]);
        });

        // A switch in trailing padding can resume far enough back to refetch content cycles,
        // which every segment's earlier release makes padding (demoted). The member is still
        // past its content: what it has buffered and credited stands, so the trailing phase
        // goes on through the refetch rather than starting over, and the content cycles'
        // buffer directives release nothing.
        it('a switch in trailing padding whose refetch reaches back into content stays in the trailing phase', function () {
            const seen = {};
            for (const member of [LONG, SHORT]) {
                defenseController.reset();
                defenseController.addExtendedManifest({
                    start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
                    streams: ['rep_low', 'rep_high'].map(label => ({ label, init: [{ buffer: true }], data: member, prefetchBursts: 2 }))
                });
                override.reset();
                context._dodgeHandler = dodgeHandlerMock({ getLastCompletedCycle: () => 6 });
                playLowCycles(representationFor('rep_low'), 7);
                const repHigh = representationFor('rep_high');
                override.updateDefendedStreamInfo(repHigh);
                const trailing = [override.getIsTrailing()];
                const got = [];
                for (let r = override.getNextSegmentRequest({}, repHigh), n = 0; r && n < 20;
                    r = override.getNextSegmentRequest({}, repHigh), n++) {
                    got.push([r.cyclePosition, r.padding, r.trail, r.trailingIndex]);
                    trailing.push(override.getIsTrailing());
                }
                seen[member === SHORT ? 'short' : 'long'] = { got, trailing };
                context._dodgeHandler = undefined;
            }
            expect(seen.short.got.map(r => r[0])).to.deep.equal(seen.long.got.map(r => r[0]));
            expect(seen.short.got).to.deep.equal([
                [2, true, true, -1], [3, true, true, -1], [4, true, true, -1],
                [5, true, true, 2], [6, true, true, -1], [7, true, true, 3]
            ]);
            expect(seen.short.trailing).to.deep.equal([true, true, true, true, true, true, false]);
        });

        // dash.js's fast switch resumes through getSegmentRequestForTime at a time a little
        // ahead of the playhead, in content for a member whose playhead is still there.
        it('a fast switch in trailing padding resumes where the switch did, as a longer member\'s', function () {
            segmentsController.getSegmentByTime.callsFake((r, time) => makeSegment(r, Math.floor(time / 4)));
            const sent = [];
            for (const member of [LONG, SHORT]) {
                defenseController.reset();
                defenseController.addExtendedManifest({
                    start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
                    streams: ['rep_low', 'rep_high'].map(label => ({ label, init: [{ buffer: true }], data: member, prefetchBursts: 1 }))
                });
                override.reset();
                context._dodgeHandler = dodgeHandlerMock({ getLastCompletedCycle: () => 5 });
                playLowCycles(representationFor('rep_low'), 6);
                const repHigh = representationFor('rep_high');
                override.updateDefendedStreamInfo(repHigh);
                const got = [];
                for (let r = override.getSegmentRequestForTime({}, repHigh, 4), n = 0; r && n < 20;
                    r = override.getNextSegmentRequest({}, repHigh), n++) {
                    got.push(r.cyclePosition);
                }
                sent.push(got);
                context._dodgeHandler = undefined;
            }
            expect(sent[1]).to.deep.equal(sent[0]);
            expect(sent[1]).to.deep.equal([4, 5, 6, 7]);
        });

        // A plan with quality overrides: a switched cycle group is one request at a lower
        // representation and padding at the stream's own, and the shorter member's trailing
        // padding carries padding at the same representations where the longer member has
        // its switched group. A switch in that padding must resume both alike, overrides
        // included, whatever the prefetching.
        it('two members of a set with quality overrides send the same requests after a switch in one member\'s trailing padding', function () {
            const LONG_OVERRIDES = [
                { index: 0 }, { index: 0, buffer: true },
                { index: 1, quality: 'rep_low' }, { index: 0, padding: true, buffer: [1] },
                { index: 2 }, { index: 2, buffer: true },
                { index: 3, quality: 'rep_low' }, { index: 2, padding: true, buffer: true }
            ];
            const SHORT_OVERRIDES = [
                { index: 0 }, { index: 0, buffer: true },
                { index: 1, quality: 'rep_low' }, { index: 0, padding: true, buffer: [1] },
                { index: 1, padding: true }, { index: 1, padding: true, buffer: true },
                { index: 1, padding: true, quality: 'rep_low' }, { index: 1, padding: true, buffer: true }
            ];
            for (const prefetchBursts of [undefined, 1, 2]) {
                for (const n of [4, 5, 6, 7]) {
                    const sent = [];
                    for (const member of [LONG_OVERRIDES, SHORT_OVERRIDES]) {
                        defenseController.reset();
                        defenseController.addExtendedManifest({
                            start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
                            streams: ['rep_low', 'rep_high'].map(label => ({
                                label,
                                init: label === 'rep_high' ? [{ buffer: true }, { quality: 'rep_low', buffer: true }]
                                    : [{ buffer: true }],
                                data: member,
                                prefetchBursts
                            }))
                        });
                        override.reset();
                        const repLow = representationFor('rep_low');
                        const repHigh = representationFor('rep_high');
                        adapter.getVoRepresentations.returns([repLow, repHigh]);
                        context._dodgeHandler = dodgeHandlerMock({ getLastCompletedCycle: () => n - 1 });
                        playLowCycles(repLow, n);
                        override.updateDefendedStreamInfo(repHigh);
                        const got = [];
                        for (let r = override.getNextSegmentRequest({}, repHigh), k = 0; r && k < 20;
                            r = override.getNextSegmentRequest({}, repHigh), k++) {
                            got.push([r.cyclePosition, JSON.stringify(r.buffer), r.representation.id]);
                        }
                        sent.push(got);
                    }
                    context._dodgeHandler = undefined;
                    const label = 'prefetch ' + prefetchBursts + ', switch after ' + n + ' cycles';
                    expect(sent[1], label).to.deep.equal(sent[0]);
                    expect(sent[1].length, label).to.be.above(0);
                    expect(sent[1].filter(r => r[0] === 6).map(r => r[2]), label).to.deep.equal(['rep_low']);
                }
            }
        });

        // A seek back into content ends the trailing phase: from there, the plan's content is
        // requested anew, and its trailing buffer directives come again with their indices.
        it('a seek back into content ends the trailing phase, and the trailing buffer directives come again', function () {
            defenseController.addExtendedManifest({
                start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
                streams: ['rep_low'].map(label => ({ label, init: [{ buffer: true }], data: SHORT }))
            });
            const repLow = representationFor('rep_low');
            override.updateDefendedStreamInfo(repLow);
            override.getInitRequest({}, repLow);
            for (let i = 0; i < 6; i++) {
                override.getNextSegmentRequest({}, repLow);
            }
            expect(override.getIsTrailing()).to.be.true; // jshint ignore:line
            eventBus.trigger(MediaPlayerEvents.PLAYBACK_SEEKING, { seekTime: 0 });
            segmentsController.getSegmentByTime.callsFake((r, time) => makeSegment(r, Math.floor(time / 4)));
            const got = [];
            for (let r = override.getSegmentRequestForTime({}, repLow, 0), n = 0; r && n < 20;
                r = override.getNextSegmentRequest({}, repLow), n++) {
                got.push([r.cyclePosition, r.trail, r.trailingIndex, override.getIsTrailing()]);
            }
            expect(got).to.deep.equal([
                [0, false, -1, false], [1, false, -1, false], [2, false, -1, false], [3, false, -1, true],
                [4, true, -1, true], [5, true, 2, true], [6, true, -1, true], [7, true, 3, false]
            ]);
        });

        const CARRY_A = [
            { index: 0 }, { index: 1 }, { index: 0, buffer: [0] },
            { index: 5, padding: true }, { index: 2 }, { index: 1, buffer: [1] },
            { index: 2 }, { index: 3 }, { index: 2, buffer: [2] },
            { index: 3, buffer: [3] }
        ];
        const CARRY_B = [
            { index: 0 }, { index: 0 }, { index: 0, buffer: [0] },
            { index: 1 }, { index: 7, padding: true }, { index: 1, buffer: [1] },
            { index: 2 }, { index: 2 }, { index: 2, buffer: [2] },
            { index: 3, buffer: [3] }
        ];

        function carryMembersAfter(resume, prefetchBursts) {
            const out = [];
            for (const member of [CARRY_A, CARRY_B]) {
                defenseController.reset();
                defenseController.addExtendedManifest({
                    start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
                    streams: ['rep_low', 'rep_mid', 'rep_high'].map(label =>
                        ({ label, init: [{ buffer: true }], data: member, prefetchBursts }))
                });
                override.reset();
                const sent = [];
                for (let r = resume(); r; r = override.getNextSegmentRequest({}, representationFor('rep_high'))) {
                    sent.push(JSON.stringify(r.buffer));
                }
                out.push(sent);
            }
            return out;
        }

        it('two members that declare their prefetch send the same requests after a seek or a switch', function () {
            segmentsController.getSegmentByTime.callsFake((r, time) => makeSegment(r, Math.floor(time / 4)));
            const seek = (t) => () => {
                const repHigh = representationFor('rep_high');
                override.updateDefendedStreamInfo(repHigh);
                override.getInitRequest({}, repHigh);
                return override.getSegmentRequestForTime({}, repHigh, t);
            };
            const switchAfter = (n) => () => {
                playLowCycles(representationFor('rep_low'), n);
                const repHigh = representationFor('rep_high');
                override.updateDefendedStreamInfo(repHigh);
                return override.getNextSegmentRequest({}, repHigh);
            };
            for (const t of [0, 4, 8, 12]) {
                const [a, b] = carryMembersAfter(seek(t), 1);
                expect(a, 'seek to ' + t).to.deep.equal(b);
            }
            for (const n of [1, 3, 4, 6, 8]) {
                const [a, b] = carryMembersAfter(switchAfter(n), 1);
                expect(a, 'switch after ' + n + ' cycles').to.deep.equal(b);
            }
            // Undeclared, the walk back tells them apart: what the field is for. Kept as
            // the comparison's positive control, which shows it sees a difference of this
            // kind; a default that made such members agree would fail it, and should.
            const [a, b] = carryMembersAfter(seek(8), undefined);
            expect(a).to.not.deep.equal(b);
        });

        const WINDOWS = [
            { index: 0 }, { index: 1 }, { index: 2 }, { index: 3, buffer: [0, 1, 2, 3] },
            { index: 4 }, { index: 5 }, { index: 6 }, { index: 7, buffer: [4, 5, 6, 7] }
        ];

        function addWindows() {
            defenseController.addExtendedManifest({
                start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
                streams: [
                    { label: 'rep_low', init: [{ buffer: true }], data: WINDOWS },
                    { label: 'rep_high', init: [{ buffer: true }], data: WINDOWS }
                ]
            });
        }

        it('after a switch, a request for a segment already buffered resumes at the first window not buffered', function () {
            addWindows();
            playLowCycles(representationFor('rep_low'), 6); // window 0 buffered, window 1 under way
            const repHigh = representationFor('rep_high');
            override.updateDefendedStreamInfo(repHigh);
            override.getInitRequest({}, repHigh);
            segmentsController.getSegmentByTime.callsFake((r, time) => makeSegment(r, Math.floor(time / 4)));
            const first = override.getSegmentRequestForTime({}, repHigh, 8); // segment 2, buffered at rep_low
            // Window 1 from its start; segment 4 was complete at rep_low and the switch
            // released it, so it goes out as padding.
            expect([first.index, first.padding]).to.deep.equal([4, true]);
            const second = override.getNextSegmentRequest({}, repHigh);
            expect([second.index, second.padding]).to.deep.equal([5, false]);
        });

        it('a switch with the cursor on an answered buffer directive resumes at the next window', function () {
            addWindows();
            context._dodgeHandler = dodgeHandlerMock({ getLastCompletedCycle: sinon.stub().returns(3) });
            playLowCycles(representationFor('rep_low'), 4); // cursor on window 0's buffer directive
            const repHigh = representationFor('rep_high');
            override.updateDefendedStreamInfo(repHigh);
            override.getInitRequest({}, repHigh);
            segmentsController.getSegmentByTime.callsFake((r, time) => makeSegment(r, Math.floor(time / 4)));
            const first = override.getSegmentRequestForTime({}, repHigh, 8); // segment 2
            expect([first.index, first.padding]).to.deep.equal([4, false]);
            expect(context._dodgeHandler.getLastCompletedCycle.calledWith(sinon.match.any, sinon.match.any, 'rep_low')).to.be.true; // jshint ignore:line
        });

        it('requests carry their cycle position', function () {
            addWindows();
            const repLow = representationFor('rep_low');
            override.updateDefendedStreamInfo(repLow);
            override.getInitRequest({}, repLow);
            expect([0, 1].map(() => override.getNextSegmentRequest({}, repLow).cyclePosition)).to.deep.equal([0, 1]);
        });

        it('after a seek, a request for a segment already released is fetched again from its window', function () {
            addWindows();
            playLowCycles(representationFor('rep_low'), 6);
            const repHigh = representationFor('rep_high');
            override.updateDefendedStreamInfo(repHigh);
            override.getInitRequest({}, repHigh);
            segmentsController.getSegmentByTime.callsFake((r, time) => makeSegment(r, Math.floor(time / 4)));
            // A seek to where nothing is buffered, as the stream processor override tells it, 1 s into segment 2.
            override.restartInitCycles(repHigh, true, 9);
            eventBus.trigger(MediaPlayerEvents.PLAYBACK_SEEKING, { seekTime: 9 });
            const first = override.getSegmentRequestForTime({}, repHigh, 9);
            expect([first.index, first.padding]).to.deep.equal([0, true]);
        });

        // A buffer directive per segment and one burst of prefetch declared.
        const PER_SLOT = [
            { index: 0 }, { index: 0, buffer: [0] }, { index: 1 }, { index: 1, buffer: [1] },
            { index: 2 }, { index: 2, buffer: [2] }, { index: 3 }, { index: 3, buffer: [3] },
            { index: 4 }, { index: 4, buffer: [4] }
        ];
        const AFTER_SEGMENT_2 = [[2, true], [2, true], [3, false], [3, false], [4, false], [4, false]];

        function addThreeRungs() {
            defenseController.addExtendedManifest({
                start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
                streams: ['rep_low', 'rep_mid', 'rep_high'].map(label =>
                    ({ label, init: [{ buffer: true }], data: PER_SLOT, prefetchBursts: 1 }))
            });
        }

        function drain(representation) {
            const got = [];
            for (let r = override.getNextSegmentRequest({}, representation); r;
                r = override.getNextSegmentRequest({}, representation)) {
                got.push([r.index, r.padding]);
            }
            return got;
        }

        it('a second switch before any real request resumes where the first did', function () {
            for (const sent of [0, 1, 2]) {
                defenseController.reset();
                override.reset();
                addThreeRungs();
                playLowCycles(representationFor('rep_low'), 7); // segments 0 to 2 released, 3 under way
                const repMid = representationFor('rep_mid');
                override.updateDefendedStreamInfo(repMid);
                override.getInitRequest({}, repMid);
                for (let i = 0; i < sent; i++) {
                    expect(override.getNextSegmentRequest({}, repMid).padding, 'padding sent ' + i).to.be.true; // jshint ignore:line
                }
                const repHigh = representationFor('rep_high');
                override.updateDefendedStreamInfo(repHigh);
                override.getInitRequest({}, repHigh);
                // Segment 2's burst as padding, as the first switch sent it, then
                // segment 3 on: neither the title from segment 0 nor segment 2 again.
                expect(drain(repHigh), sent + ' padding cycles sent between the switches').to.deep.equal(AFTER_SEGMENT_2);
            }
        });

        it('a switch after a seek, before any real request, resumes where the seek did', function () {
            addThreeRungs();
            segmentsController.getSegmentByTime.callsFake((r, time) => makeSegment(r, Math.floor(time / 4)));
            const repMid = representationFor('rep_mid');
            override.updateDefendedStreamInfo(repMid);
            override.getInitRequest({}, repMid);
            eventBus.trigger(MediaPlayerEvents.PLAYBACK_SEEKING, { seekTime: 12 });
            const first = override.getSegmentRequestForTime({}, repMid, 12); // segment 3
            expect([first.index, first.padding]).to.deep.equal([2, true]);
            const repHigh = representationFor('rep_high');
            override.updateDefendedStreamInfo(repHigh);
            override.getInitRequest({}, repHigh);
            expect(drain(repHigh)).to.deep.equal(AFTER_SEGMENT_2);
        });

        it('two members send the same requests after two switches with no real request between them', function () {
            const twoSwitches = (n) => () => {
                playLowCycles(representationFor('rep_low'), n);
                const repMid = representationFor('rep_mid');
                override.updateDefendedStreamInfo(repMid);
                override.getInitRequest({}, repMid);
                const repHigh = representationFor('rep_high');
                override.updateDefendedStreamInfo(repHigh);
                return override.getNextSegmentRequest({}, repHigh);
            };
            for (const n of [1, 3, 4, 6, 8]) {
                const [a, b] = carryMembersAfter(twoSwitches(n), 1);
                expect(a, 'switches after ' + n + ' cycles').to.deep.equal(b);
            }
        });

        it('two members of a set send the same requests after two switches in one member\'s trailing padding', function () {
            for (const n of [5, 6, 7]) {
                const sent = [];
                for (const member of [LONG, SHORT]) {
                    defenseController.reset();
                    defenseController.addExtendedManifest({
                        start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
                        streams: ['rep_low', 'rep_mid', 'rep_high'].map(label => ({ label, init: [{ buffer: true }], data: member }))
                    });
                    override.reset();
                    playLowCycles(representationFor('rep_low'), n);
                    override.updateDefendedStreamInfo(representationFor('rep_mid'));
                    const repHigh = representationFor('rep_high');
                    override.updateDefendedStreamInfo(repHigh);
                    const got = [];
                    for (let r = override.getNextSegmentRequest({}, repHigh); r;
                        r = override.getNextSegmentRequest({}, repHigh)) {
                        got.push(JSON.stringify(r.buffer));
                    }
                    sent.push(got);
                }
                expect(sent[0], 'switches after ' + n + ' cycles').to.deep.equal(sent[1]);
                expect(sent[1].length, 'switches after ' + n + ' cycles').to.be.below(8);
            }
        });

        it('starts over when the new representation has no cycle for that segment index', function () {
            addTwoRepresentations([{ index: 0, buffer: true }]);
            const repLow = representationFor('rep_low');
            playLowThrough(repLow, 1);

            const repHigh = representationFor('rep_high');
            override.updateDefendedStreamInfo(repHigh);
            const next = override.getNextSegmentRequest({}, repHigh);
            expect(next.index).to.equal(0);
        });

        it('restarts the init sequence for the new representation', function () {
            addTwoRepresentations();
            const repLow = representationFor('rep_low');
            playLowThrough(repLow, 1);
            expect(override.getRemainingInitCycles()).to.equal(0);

            const repHigh = representationFor('rep_high');
            override.updateDefendedStreamInfo(repHigh);
            expect(override.getRemainingInitCycles()).to.equal(2);
        });

        it('reports the incoming representation init cycles before the switch is applied', function () {
            addTwoRepresentations();
            const repLow = representationFor('rep_low');
            playLowThrough(repLow, 1);

            // The scheduler asks before StreamProcessor calls
            // updateDefendedStreamInfo. Answering with rep_low's count, which is
            // 0 by now, sends it down the media path, and rep_high's first media
            // segment goes out before rep_high's init segment.
            const repHigh = representationFor('rep_high');
            expect(override.getRemainingInitCycles(repHigh)).to.equal(2);
        });

        it('reports the remaining init cycles of the representation in use when it is unchanged', function () {
            addTwoRepresentations();
            const repLow = representationFor('rep_low');
            override.updateDefendedStreamInfo(repLow);
            override.getInitRequest({}, repLow);
            expect(override.getRemainingInitCycles(repLow)).to.equal(1);
        });

        it('reports -1 for a representation the extended manifest does not cover', function () {
            addTwoRepresentations();
            const repLow = representationFor('rep_low');
            playLowThrough(repLow, 1); // rep_low has no init cycles left

            const repUncovered = representationFor('rep_uncovered');
            expect(override.getRemainingInitCycles(repUncovered)).to.equal(-1);
        });

        it('still reports 0 for a covered representation that needs no init cycles', function () {
            defenseController.addExtendedManifest({
                start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
                streams: [
                    { label: 'rep_low', init: [{ buffer: true }], data: [{ index: 0, buffer: true }] },
                    { label: 'rep_selfinit', data: [{ index: 0, buffer: true }] }
                ]
            });
            const repLow = representationFor('rep_low');
            override.updateDefendedStreamInfo(repLow);
            override.getInitRequest({}, repLow);

            // Covered but self-initialized: 0 is the honest answer, not "no opinion".
            const repSelfInit = representationFor('rep_selfinit');
            expect(override.getRemainingInitCycles(repSelfInit)).to.equal(0);
        });
    });

    // StreamProcessor calls updateDefendedStreamInfo before every init and media
    // request, and before appendInitSegmentFromCache, so it is the one point that
    // reliably precedes anything the incoming representation appends.

    describe('Representation switch announcement', function () {

        let switchSpy, switchListener;

        beforeEach(function () {
            Events.extend(DodgeEvents);
            switchSpy = sinon.spy();
            switchListener = {};
            eventBus.on(Events.REPRESENTATION_SWITCHED, switchSpy, switchListener);

            defenseController.addExtendedManifest({
                start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
                streams: [
                    { label: 'rep0', init: [{ buffer: true }], data: [{ index: 0, buffer: true }] },
                    { label: 'rep1', init: [{ buffer: true }], data: [{ index: 0, buffer: true }] }
                ]
            });
        });

        afterEach(function () {
            eventBus.off(Events.REPRESENTATION_SWITCHED, switchSpy, switchListener);
        });

        function representationFor(label) {
            const representation = makeRepresentation();
            representation.id = label;
            return representation;
        }

        it('announces a change of home representation', function () {
            override.updateDefendedStreamInfo(representationFor('rep0'));
            expect(switchSpy.called).to.be.false; // jshint ignore:line

            override.updateDefendedStreamInfo(representationFor('rep1'));

            expect(switchSpy.calledOnce).to.be.true; // jshint ignore:line
        });

        it('names the representation being left', function () {
            override.updateDefendedStreamInfo(representationFor('rep0'));
            override.updateDefendedStreamInfo(representationFor('rep1'));

            expect(switchSpy.firstCall.args[0].previousRepresentationId).to.equal('rep0');
        });

        it('scopes the announcement to its stream and media type', function () {
            override.updateDefendedStreamInfo(representationFor('rep0'));
            override.updateDefendedStreamInfo(representationFor('rep1'));

            const payload = switchSpy.firstCall.args[0];
            expect(payload.streamId).to.equal('stream-1');
            expect(payload.mediaType).to.equal('video');
        });

        // Handlers run synchronously inside updateDefendedStreamInfo, so the
        // override's own state has to be settled before the announcement goes
        // out. Otherwise a handler that asks the override anything reads
        // half-applied state for the switch that is still in progress.
        it('announces only once its own state is settled', function () {
            const observed = {};
            const observer = () => {
                observed.lastSegment = override.getLastSegment();
                observed.remainingInitCycles = override.getRemainingInitCycles();
            };
            const observerScope = {};
            eventBus.on(Events.REPRESENTATION_SWITCHED, observer, observerScope);

            try {
                const repLow = representationFor('rep0');
                override.updateDefendedStreamInfo(repLow);
                override.getInitRequest({}, repLow);
                override.getNextSegmentRequest({}, repLow);
                expect(override.getLastSegment()).to.not.be.null; // jshint ignore:line

                override.updateDefendedStreamInfo(representationFor('rep1'));

                expect(observed.lastSegment).to.be.null; // jshint ignore:line
                expect(observed.remainingInitCycles).to.equal(1); // rep1's own count
            } finally {
                eventBus.off(Events.REPRESENTATION_SWITCHED, observer, observerScope);
            }
        });

        // SW-13: what the representation being left had queued covers media that a seek clearing the buffer, made
        // before the switch was seen, took out; released then, it went in after the clear.
        it('says whether a seek that cleared the buffer came before the switch was seen', function () {
            const pc = {
                getTimeSinceStreamEnd: sinon.stub().returns(0),
                getStreamEndTime: sinon.stub().returns(4),
                getTime: sinon.stub().returns(0),
            };
            const seekOverride = DodgeDashHandlerOverride.call(
                { context, parent: mockParent, factory: {} },
                {
                    adapter, eventBus, events: Events,
                    debug: Debug(context).getInstance(),
                    settings: Settings(context).getInstance(),
                    urlUtils: URLUtils(context).getInstance(),
                    segmentsController,
                    baseURLController: objectsHelper.getDummyBaseURLController(),
                    timelineConverter: objectsHelper.getDummyTimelineConverter(),
                    playbackController: pc,
                }
            );
            seekOverride.updateDefendedStreamInfo(representationFor('rep0'));
            seekOverride.updateDefendedStreamInfo(representationFor('rep1'));
            seekOverride.restartInitCycles(representationFor('rep1'), true, 2);
            seekOverride.updateDefendedStreamInfo(representationFor('rep0'));

            expect(switchSpy.getCalls().map((call) => call.args[0].isAfterClearingSeek)).to.deep.equal([false, true]);
        });

        it('stays quiet while the home representation is unchanged', function () {
            override.updateDefendedStreamInfo(representationFor('rep0'));
            override.updateDefendedStreamInfo(representationFor('rep0'));

            expect(switchSpy.called).to.be.false; // jshint ignore:line
        });
    });

    // A seek can abort an in-flight init segment append, after which
    // StreamProcessor asks for the init segment again. The cycle sequence is how
    // init segments reach the buffer, so it has to be served a second time.

    describe('Init cycle replay', function () {

        beforeEach(function () {
            defenseController.addExtendedManifest(makeManifest());
            override.updateDefendedStreamInfo(rep);
        });

        function consumeInitCycles() {
            override.getInitRequest({}, rep);
            override.getInitRequest({}, rep);
        }

        it('reports the full init cycle count again', function () {
            consumeInitCycles();
            expect(override.getRemainingInitCycles()).to.equal(0);

            expect(override.restartInitCycles()).to.equal(2);
        });

        it('serves the first init cycle again', function () {
            consumeInitCycles();
            override.restartInitCycles();

            const request = override.getInitRequest({}, rep);
            expect(request).to.exist; // jshint ignore:line
            expect(request.range).to.equal('0-855');
            expect(request.full).to.be.false; // jshint ignore:line
        });

        it('serves the whole sequence again, ending on the flushing cycle', function () {
            consumeInitCycles();
            override.restartInitCycles();

            override.getInitRequest({}, rep);
            const last = override.getInitRequest({}, rep);
            expect(last.range).to.equal('856-1711');
            expect(last.full).to.be.true; // jshint ignore:line
            expect(last.buffer).to.be.true; // jshint ignore:line
        });

        // A seek to where nothing is buffered may abort a piece of an init that is under way; the stream processor
        // override restarts the sequence then (SW-6), and the pieces already requested go out again with the rest.
        it('restarted in the middle of the sequence, serves all of it again from the first cycle', function () {
            override.getInitRequest({}, rep);
            expect(override.restartInitCycles(rep)).to.equal(2);
            expect(override.getRemainingInitCycles()).to.equal(2);

            expect(override.getInitRequest({}, rep).range).to.equal('0-855');
            expect(override.getInitRequest({}, rep).range).to.equal('856-1711');
            expect(override.getRemainingInitCycles()).to.equal(0);
        });

        it('leaves the data cycle position alone', function () {
            consumeInitCycles();
            override.getNextSegmentRequest({}, rep); // data cycle 0

            override.restartInitCycles();

            // Replaying init cycles must not rewind playback to the first segment.
            const next = override.getNextSegmentRequest({}, rep);
            expect(next.index).to.equal(1);
        });

        it('reports -1 when no defense covers the stream', function () {
            override.updateDefendedStreamInfo(null);
            expect(override.restartInitCycles()).to.equal(-1);
        });

        it('reports 0 for a covered self-initialized stream', function () {
            defenseController.addExtendedManifest({
                start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
                streams: [{ label: 'rep_selfinit', data: [{ index: 0, buffer: true }] }]
            });
            const repSelfInit = makeRepresentation();
            repSelfInit.id = 'rep_selfinit';
            override.updateDefendedStreamInfo(repSelfInit);

            expect(override.restartInitCycles()).to.equal(0);
        });
    });

    describe('A finished plan at the end of the stream', function () {

        beforeEach(function () {
            defenseController.addExtendedManifest(makeManifest());
            override.updateDefendedStreamInfo(rep);
            override.getInitRequest({}, rep);
            override.getInitRequest({}, rep);
        });

        it('is not finished while cycles remain', function () {
            override.getNextSegmentRequest({}, rep);
            expect(override.isDefendedPlanFinished(rep, 100)).to.be.false; // jshint ignore:line
        });

        it('is finished once every cycle has been requested', function () {
            while (override.getNextSegmentRequest({}, rep)) { /* the whole plan */ }
            expect(override.isDefendedPlanFinished(rep, 100)).to.be.true; // jshint ignore:line
        });

        it('is never finished for a stream no defense covers', function () {
            override.updateDefendedStreamInfo(null);
            expect(override.isDefendedPlanFinished(rep, 100)).to.be.false; // jshint ignore:line
        });
    });

    describe('Init cycle replay at the end of the stream', function () {
        let pc, endOverride;

        beforeEach(function () {
            pc = {
                getTimeSinceStreamEnd: sinon.stub().returns(0),
                getStreamEndTime: sinon.stub().returns(100),
                getTime: sinon.stub().returns(0),
            };
            endOverride = DodgeDashHandlerOverride.call(
                { context, parent: mockParent, factory: {} },
                {
                    adapter, eventBus, events: Events,
                    debug: Debug(context).getInstance(),
                    settings: Settings(context).getInstance(),
                    urlUtils: URLUtils(context).getInstance(),
                    segmentsController,
                    baseURLController: objectsHelper.getDummyBaseURLController(),
                    timelineConverter: objectsHelper.getDummyTimelineConverter(),
                    playbackController: pc,
                }
            );
            defenseController.addExtendedManifest(makeManifest());
            endOverride.updateDefendedStreamInfo(rep);
            endOverride.getInitRequest({}, rep);
            endOverride.getInitRequest({}, rep);
        });

        // The whole plan, each response in: a seek's abort cuts off nothing of a plan that has gone out.
        function requestEveryCycle() {
            let request;
            while ((request = endOverride.getNextSegmentRequest({}, rep))) {
                eventBus.trigger(Events.FRAGMENT_LOADING_COMPLETED,
                    { request, response: new ArrayBuffer(8), sender: {} },
                    { streamId: 'stream-1', mediaType: 'video' });
            }
        }

        it('does not replay after the plan is out and the playhead is at the end', function () {
            requestEveryCycle();
            pc.getTime.returns(99.999999);

            expect(endOverride.restartInitCycles(rep)).to.equal(0);
            expect(endOverride.getInitRequest({}, rep)).to.be.null; // jshint ignore:line
        });

        it('does not replay once playback is past the end either', function () {
            pc.getTimeSinceStreamEnd.returns(0.5);
            pc.getTime.returns(100);

            expect(endOverride.restartInitCycles(rep)).to.equal(0);
        });

        it('replays for a seek back into content after the plan is out', function () {
            requestEveryCycle();
            pc.getTime.returns(40);

            expect(endOverride.restartInitCycles(rep)).to.equal(2);
        });

        it('replays at the end while cycles remain', function () {
            pc.getTime.returns(99.999999);

            expect(endOverride.restartInitCycles(rep)).to.equal(2);
        });

        it('takes no target for past the finished plan while cycles remain', function () {
            expect(endOverride.isPastFinishedPlan(rep, 8)).to.be.false; // jshint ignore:line
            expect(endOverride.isPastFinishedPlan(rep, 100)).to.be.false; // jshint ignore:line
        });

        // A seek of the viewer's past the plan's end while cycles remain goes on with the plan (SW-11), its init
        // cycles first, in every member.
        it('replays at a seek that clears the buffer past the plan\'s end while cycles remain', function () {
            pc.getStreamEndTime.returns(8);
            pc.getTime.returns(8);

            expect(endOverride.restartInitCycles(rep, true)).to.equal(2);
        });

        // SW-13: what the media type had assembled and not yet released, or collected in pieces, covers media a seek
        // that clears the buffer takes out, and the plan fetches again what it needs from where the seek resumes. Past
        // the plan's end while cycles remain the plan goes on from where it was (SW-11), and its segments under way
        // need it.
        describe('what the media type had queued, at a seek that clears the buffer', function () {
            let dropQueued;

            beforeEach(function () {
                dropQueued = sinon.spy();
                context._dodgeHandler = dodgeHandlerMock({ dropQueued });
                pc.getStreamEndTime.returns(8);
            });

            afterEach(function () {
                context._dodgeHandler = undefined;
            });

            it('is dropped, for the stream and media type, where the seek resumes the plan at its target', function () {
                endOverride.restartInitCycles(rep, true, 7);

                expect(dropQueued.calledOnceWithExactly('stream-1', 'video')).to.be.true; // jshint ignore:line
            });

            it('is dropped where the seek resumes for the plan\'s last segment', function () {
                endOverride.restartInitCycles(rep, true, 8.25);

                expect(dropQueued.calledOnce).to.be.true; // jshint ignore:line
            });

            it('is kept where the seek\'s resume lies past the plan while cycles remain, the plan going on from where it was', function () {
                endOverride.restartInitCycles(rep, true, 8.6);

                expect(dropQueued.called).to.be.false; // jshint ignore:line
            });

            it('is kept at dash.js\'s own ask for the init', function () {
                endOverride.restartInitCycles(rep);

                expect(dropQueued.called).to.be.false; // jshint ignore:line
            });
        });

        // END-13, SW-12: a defended stream clears all of its buffer at a seek of the viewer's it takes for unbuffered,
        // which every seek within a period that has sent its plan, its next period loading, is; the stream then fetches
        // from the target, init first, wherever the target lies.
        describe('a seek that clears the buffer, once the plan is out', function () {
            beforeEach(function () {
                requestEveryCycle();
                pc.getStreamEndTime.returns(8);
            });

            it('replays the init cycles for a target within the last segment', function () {
                pc.getTime.returns(7);

                expect(endOverride.restartInitCycles(rep, true)).to.equal(2);
            });

            // A target at the plan's end or past it has nothing left to fetch (SW-11): the buffer controller keeps
            // the buffer there in every member, and dash.js's asks there get nothing.
            it('takes a target at the plan\'s end or past it for past the finished plan, and dash.js\'s asks there get nothing', function () {
                pc.getTime.returns(8);

                expect(endOverride.isPastFinishedPlan(rep, 8)).to.be.true; // jshint ignore:line
                expect(endOverride.isPastFinishedPlan(rep, 8.25)).to.be.true; // jshint ignore:line
                expect(endOverride.isPastFinishedPlan(rep, 7.9)).to.be.false; // jshint ignore:line
                expect(endOverride.restartInitCycles(rep)).to.equal(0);
                expect(endOverride.getSegmentRequestForTime({}, rep, 8)).to.be.null; // jshint ignore:line
            });

            it('resumes at a target within the last segment', function () {
                pc.getTime.returns(7);
                segmentsController.getSegmentByTime = sinon.stub().callsFake((r, time) => makeSegment(r, Math.floor(time / 4)));
                endOverride.restartInitCycles(rep, true);
                endOverride.getInitRequest({}, rep);
                endOverride.getInitRequest({}, rep);

                const request = endOverride.getSegmentRequestForTime({}, rep, 7);
                expect(request).to.exist; // jshint ignore:line
                expect(request.index).to.equal(0);
            });

            // SW-11: a target past the plan's end, which a member whose media runs long has media at, is the end of the
            // stream in every member, beyond the half second past it where a seek resumes for the plan's last segment.
            it('takes a target past where a seek resumes for the plan\'s last segment for the end of the stream', function () {
                pc.getTime.returns(8.6);
                segmentsController.getSegmentByTime = sinon.stub().callsFake((r, time) => makeSegment(r, Math.floor(time / 4)));
                endOverride.restartInitCycles(rep, true);
                endOverride.getInitRequest({}, rep);
                endOverride.getInitRequest({}, rep);

                expect(endOverride.getSegmentRequestForTime({}, rep, 8.6)).to.be.null; // jshint ignore:line
            });

            // An abort before the target's media has dash.js ask for the init again, which is still the target's.
            it('replays them again where dash.js asks for the init once more before the target\'s media', function () {
                pc.getTime.returns(7);
                endOverride.restartInitCycles(rep, true);
                endOverride.getInitRequest({}, rep);
                endOverride.getInitRequest({}, rep);

                expect(endOverride.restartInitCycles(rep)).to.equal(2);
            });

            // A switch that replaces the buffer after such a seek resumes at the playhead clock, the seek's resume
            // included: dash.js's ask for the init at the end of the stream afterwards is not that seek's.
            it('a switch that replaces the buffer after it takes over its resume', function () {
                pc.getTime.returns(7);
                segmentsController.getSegmentByTime = sinon.stub().callsFake((r, time) => makeSegment(r, Math.floor(time / 4)));
                endOverride.restartInitCycles(rep, true);
                context._dodgeHandler = dodgeHandlerMock({ getPlayheadClock: () => ({ getTime: () => 7 }) });
                eventBus.trigger(Events.BUFFER_REPLACEMENT_STARTED, { mediaType: 'video', streamId: 'stream-1' },
                    { mediaType: 'video', streamId: 'stream-1' });
                endOverride.getInitRequest({}, rep);
                endOverride.getInitRequest({}, rep);
                expect(endOverride.getSegmentRequestForTime({}, rep, 7)).to.exist; // jshint ignore:line
                requestEveryCycle();
                pc.getTime.returns(7.99);

                expect(endOverride.restartInitCycles(rep)).to.equal(0);
            });

            it('dash.js\'s own seek to the end afterwards gets nothing again', function () {
                pc.getTime.returns(7);
                segmentsController.getSegmentByTime = sinon.stub().callsFake((r, time) => makeSegment(r, Math.floor(time / 4)));
                endOverride.restartInitCycles(rep, true);
                endOverride.getInitRequest({}, rep);
                endOverride.getInitRequest({}, rep);
                endOverride.getSegmentRequestForTime({}, rep, 7);
                requestEveryCycle();

                expect(endOverride.getSegmentRequestForTime({}, rep, 7.99)).to.be.null; // jshint ignore:line
            });
        });
    });

    // SW-11: a seek of the viewer's that clears the buffer resumes one segment back where its target lies at a
    // segment's nominal start or within half a second after it.
    describe('A seek that clears the buffer at a segment\'s nominal start or just past it', function () {
        let pc, seekOverride;

        beforeEach(function () {
            pc = {
                getTimeSinceStreamEnd: sinon.stub().returns(0),
                getStreamEndTime: sinon.stub().returns(12),
                getTime: sinon.stub().returns(0),
            };
            seekOverride = DodgeDashHandlerOverride.call(
                { context, parent: mockParent, factory: {} },
                {
                    adapter, eventBus, events: Events,
                    debug: Debug(context).getInstance(),
                    settings: Settings(context).getInstance(),
                    urlUtils: URLUtils(context).getInstance(),
                    segmentsController,
                    baseURLController: objectsHelper.getDummyBaseURLController(),
                    timelineConverter: objectsHelper.getDummyTimelineConverter(),
                    playbackController: pc,
                }
            );
            defenseController.addExtendedManifest({
                start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
                streams: [{ label: 'rep0', init: [{ range: '0-855', buffer: true }],
                    data: [{ index: 0, buffer: true }, { index: 1, buffer: true }, { index: 2, buffer: true }] }]
            });
            seekOverride.updateDefendedStreamInfo(rep);
            seekOverride.getInitRequest({}, rep);
            segmentsController.getSegmentByTime = sinon.stub().callsFake((r, time) =>
                (time < 12 ? makeSegment(r, Math.floor(time / 4)) : null));
        });

        function resumeAt(time) {
            pc.getTime.returns(time);
            seekOverride.restartInitCycles(rep, true);
            seekOverride.getInitRequest({}, rep);
            return seekOverride.getSegmentRequestForTime({}, rep, time);
        }

        it('resumes for the segment before where the target lies within half a second after its nominal start', function () {
            expect(resumeAt(4.3).index).to.equal(0);
            expect(resumeAt(8.5).index).to.equal(1);
        });

        // A shorter member's seek to the nominal end of its own content, a time a page can take from its MPD, resumed
        // in its trailing padding, which appends nothing.
        it('resumes for the segment before where the target lies at a segment\'s nominal start', function () {
            expect(resumeAt(4).index).to.equal(0);
            expect(resumeAt(8).index).to.equal(1);
        });

        it('resumes for the target\'s segment further into it', function () {
            expect(resumeAt(4.6).index).to.equal(1);
        });

        it('resumes for the first segment at its start', function () {
            expect(resumeAt(0).index).to.equal(0);
        });

        it('resumes for the first segment within half a second after its start', function () {
            expect(resumeAt(0.3).index).to.equal(0);
        });

        // SW-9: a switch that replaces the buffer resumes at the segment that holds the playhead clock, and the buffer
        // controller counts the level from there; a seek that comes after it, before the switch's resume, takes the
        // resume over, as the buffer controller then counts from where a seek resumes.
        it('resumes as a seek does where the seek comes after a switch that replaced the buffer', function () {
            context._dodgeHandler = dodgeHandlerMock({ getPlayheadClock: () => ({ getTime: () => 4.3 }) });
            eventBus.trigger(Events.BUFFER_REPLACEMENT_STARTED, { mediaType: 'video', streamId: 'stream-1' },
                { mediaType: 'video', streamId: 'stream-1' });
            expect(resumeAt(4.3).index).to.equal(0);
        });

        // With cycles left to send, a target past the plan's end goes on with the plan (SW-11); within half a second
        // after it, at the end of a member's seek bar, it resumes for the plan's last segment.
        it('resumes for the plan\'s last segment where the target lies within half a second past the plan\'s end', function () {
            expect(resumeAt(12).index).to.equal(2);
            expect(resumeAt(12.25).index).to.equal(2);
        });

        // SW-11: further past the plan's end, which a member whose media runs a quarter of a second or more past its
        // nominal end (with dash.js's append window off, which otherwise cuts media off at the period's end) has in
        // its seek bar once that media is in, the plan goes on from where it was. dash.js aborts the request under way
        // at such a seek, and its cycle, which the cursor had passed, was never requested again: its segment went in
        // without that piece, or its buffer directive never came. It is requested again first, as a request whose
        // download failed is (STALL-3).
        describe('further past the plan\'s end while cycles remain', function () {
            function answer(request) {
                eventBus.trigger(Events.FRAGMENT_LOADING_COMPLETED,
                    { request, response: new ArrayBuffer(8), sender: {} },
                    { streamId: 'stream-1', mediaType: 'video' });
            }

            it('requests again the cycle whose response the seek cut off, then goes on with the plan', function () {
                answer(seekOverride.getNextSegmentRequest({}, rep)); // cycle 0
                const cutOff = seekOverride.getNextSegmentRequest({}, rep); // cycle 1, under way at the seek
                const again = resumeAt(12.6);
                expect(again).to.exist; // jshint ignore:line
                expect([again.cyclePosition, again.index]).to.deep.equal([cutOff.cyclePosition, cutOff.index]);
                expect(again).to.not.equal(cutOff);
                expect(seekOverride.getNextSegmentRequest({}, rep).cyclePosition).to.equal(2);
            });

            it('goes on from the cursor where the last cycle requested was answered', function () {
                answer(seekOverride.getNextSegmentRequest({}, rep)); // cycle 0
                answer(seekOverride.getNextSegmentRequest({}, rep)); // cycle 1
                expect(resumeAt(12.6).cyclePosition).to.equal(2);
            });

            // A target that resumes the plan elsewhere fetches from there, every cycle the seek cut off included (a
            // guard: the resume forgets what was requested before it, as before this change).
            it('leaves a seek that resumes the plan within it to the resume', function () {
                answer(seekOverride.getNextSegmentRequest({}, rep)); // cycle 0
                seekOverride.getNextSegmentRequest({}, rep); // cycle 1, under way at the seek
                expect(resumeAt(4.6).cyclePosition).to.equal(1);
                expect(seekOverride.getNextSegmentRequest({}, rep).cyclePosition).to.equal(2);
            });
        });

        // dash.js's own requests for a time, its seek fix's say, are its own.
        it('leaves a request for a time that no such seek asked for at that time\'s segment', function () {
            pc.getTime.returns(4.3);
            expect(seekOverride.getSegmentRequestForTime({}, rep, 4.3).index).to.equal(1);
        });
    });

    // SW-3: a switch resumes where the outgoing representation's cursor stood, read when the new representation's
    // first request is built. A switch that a seek clearing the buffer overtakes (ABR's empty-buffer rule, say,
    // deciding in the moment between the element's seek and dash.js's handling of it) has that request come after the
    // seek, and resumed from the cursor before the seek, the new plan went on there, far from the target the element
    // waited at, for good.
    describe('A switch whose first request comes after a seek that clears the buffer', function () {
        let pc, switchOverride, repLow, repHigh;

        function representationFor(label) {
            const representation = makeRepresentation();
            representation.id = label;
            return representation;
        }

        beforeEach(function () {
            pc = {
                getTimeSinceStreamEnd: sinon.stub().returns(0),
                getStreamEndTime: sinon.stub().returns(32),
                getTime: sinon.stub().returns(0),
            };
            switchOverride = DodgeDashHandlerOverride.call(
                { context, parent: mockParent, factory: {} },
                {
                    adapter, eventBus, events: Events,
                    debug: Debug(context).getInstance(),
                    settings: Settings(context).getInstance(),
                    urlUtils: URLUtils(context).getInstance(),
                    segmentsController,
                    baseURLController: objectsHelper.getDummyBaseURLController(),
                    timelineConverter: objectsHelper.getDummyTimelineConverter(),
                    playbackController: pc,
                }
            );
            const data = Array.from({ length: 8 }, (_, index) => ({ index, buffer: true }));
            defenseController.addExtendedManifest({
                start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
                streams: [
                    { label: 'rep_low', init: [{ range: '0-855', buffer: true }], data },
                    { label: 'rep_high', init: [{ range: '0-855', buffer: true }], data }
                ]
            });
            segmentsController.getSegmentByTime = sinon.stub().callsFake((r, time) =>
                (time < 32 ? makeSegment(r, Math.floor(time / 4)) : null));
            repLow = representationFor('rep_low');
            repHigh = representationFor('rep_high');
            // rep_low through segment 5: its cursor stands at 5 when the switch comes.
            switchOverride.updateDefendedStreamInfo(repLow);
            switchOverride.getInitRequest({}, repLow);
            for (let i = 0; i <= 5; i++) {
                switchOverride.getNextSegmentRequest({}, repLow);
            }
        });

        // The seek of the viewer's to `time` that clears the buffer. dash.js's StreamController hears PLAYBACK_SEEKING
        // first and has the stream processor override restart the init cycles for the target there, before the
        // DashHandler override hears the event; both orders are tested.
        function seekTo(time, isOverrideFirst) {
            pc.getTime.returns(time);
            if (isOverrideFirst) {
                eventBus.trigger(MediaPlayerEvents.PLAYBACK_SEEKING, { seekTime: time });
                switchOverride.restartInitCycles(repHigh, true, time);
            } else {
                switchOverride.restartInitCycles(repHigh, true, time);
                eventBus.trigger(MediaPlayerEvents.PLAYBACK_SEEKING, { seekTime: time });
            }
        }

        function firstDataRequestAfter(representation, time) {
            switchOverride.updateDefendedStreamInfo(representation);
            switchOverride.getInitRequest({}, representation);
            return switchOverride.getSegmentRequestForTime({}, representation, time);
        }

        for (const isOverrideFirst of [false, true]) {
            const order = isOverrideFirst ? ' (the override hearing the seek first)' : '';

            it('resumes at the seek\'s target where the switch is first seen after the seek' + order, function () {
                seekTo(4.6, isOverrideFirst);
                const request = firstDataRequestAfter(repHigh, 4.6);
                expect([request.index, request.representation.id]).to.deep.equal([1, 'rep_high']);
            });

            it('resumes at the seek\'s target where the switch was seen before the seek' + order, function () {
                switchOverride.updateDefendedStreamInfo(repHigh);
                seekTo(4.6, isOverrideFirst);
                const request = firstDataRequestAfter(repHigh, 4.6);
                expect([request.index, request.representation.id]).to.deep.equal([1, 'rep_high']);
            });

            // A guard: past the plan while cycles remain, the plan goes on (SW-11), from the switch's resume.
            it('goes on from the switch\'s resume where the seek lies past the plan' + order, function () {
                seekTo(33, isOverrideFirst);
                const request = firstDataRequestAfter(repHigh, 33);
                expect([request.index, request.representation.id]).to.deep.equal([5, 'rep_high']);
            });
        }

        // A guard: with no seek, the switch resumes where the cursor stood (the tests of the ABR switch above).
        it('resumes where the cursor stood where no seek comes', function () {
            switchOverride.updateDefendedStreamInfo(repHigh);
            switchOverride.getInitRequest({}, repHigh);
            expect(switchOverride.getNextSegmentRequest({}, repHigh).index).to.equal(5);
        });
    });

    // SW-3, SW-11: past the plan while cycles remain, a seek's resume does not happen and the plan goes on from where
    // it was, and so do the floors of the resume it goes on from: a switch right after a resume reads a cursor the
    // resume put back by up to prefetchBursts bursts (the tests of the ABR switch above). The seek had set them aside,
    // so a second switch within the refetch walked a further prefetchBursts bursts back, and whether ABR's switch came
    // just before the seek or just after it could differ between members.
    describe('A switch and a seek past the plan, with prefetching', function () {
        let pc, switchOverride, repLow, repHigh;

        function representationFor(label) {
            const representation = makeRepresentation();
            representation.id = label;
            return representation;
        }

        beforeEach(function () {
            pc = {
                getTimeSinceStreamEnd: sinon.stub().returns(0),
                getStreamEndTime: sinon.stub().returns(32),
                getTime: sinon.stub().returns(0),
            };
            switchOverride = DodgeDashHandlerOverride.call(
                { context, parent: mockParent, factory: {} },
                {
                    adapter, eventBus, events: Events,
                    debug: Debug(context).getInstance(),
                    settings: Settings(context).getInstance(),
                    urlUtils: URLUtils(context).getInstance(),
                    segmentsController,
                    baseURLController: objectsHelper.getDummyBaseURLController(),
                    timelineConverter: objectsHelper.getDummyTimelineConverter(),
                    playbackController: pc,
                }
            );
            const data = Array.from({ length: 8 }, (_, index) => ({ index, buffer: true }));
            defenseController.addExtendedManifest({
                start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
                streams: ['rep_low', 'rep_high'].map((label) =>
                    ({ label, init: [{ range: '0-855', buffer: true }], data, prefetchBursts: 2 }))
            });
            segmentsController.getSegmentByTime = sinon.stub().callsFake((r, time) =>
                (time < 32 ? makeSegment(r, Math.floor(time / 4)) : null));
            repLow = representationFor('rep_low');
            repHigh = representationFor('rep_high');
            switchOverride.updateDefendedStreamInfo(repLow);
            switchOverride.getInitRequest({}, repLow);
            for (let i = 0; i <= 5; i++) {
                switchOverride.getNextSegmentRequest({}, repLow);
            }
        });

        afterEach(function () {
            context._dodgeHandler = undefined;
        });

        // dash.js's StreamController hears PLAYBACK_SEEKING before the DashHandler override does, and has the
        // stream processor override restart the init cycles there; either order gives the same.
        function seekTo(time, isOverrideFirst) {
            pc.getTime.returns(time);
            if (isOverrideFirst) {
                eventBus.trigger(MediaPlayerEvents.PLAYBACK_SEEKING, { seekTime: time });
                switchOverride.restartInitCycles(repHigh, true, time);
            } else {
                switchOverride.restartInitCycles(repHigh, true, time);
                eventBus.trigger(MediaPlayerEvents.PLAYBACK_SEEKING, { seekTime: time });
            }
        }

        // A seek of the viewer's to `time` that keeps the buffer: dash.js's StreamController hears PLAYBACK_SEEKING,
        // and the stream processor override, the target buffered, restarts no init cycle.
        function keptSeekTo(time) {
            pc.getTime.returns(time);
            eventBus.trigger(MediaPlayerEvents.PLAYBACK_SEEKING, { seekTime: time });
        }

        // The cycle the stream sends first after a switch back to rep_low, the switch to rep_high's resume
        // unanswered.
        function firstIndexAfterSwitchBack() {
            switchOverride.updateDefendedStreamInfo(repLow);
            switchOverride.getInitRequest({}, repLow);
            return switchOverride.getNextSegmentRequest({}, repLow).index;
        }

        // A guard: the floors of a switch with no seek.
        it('a second switch within the refetch resumes no further back where no seek comes', function () {
            switchOverride.updateDefendedStreamInfo(repHigh);
            switchOverride.getInitRequest({}, repHigh);
            expect(switchOverride.getNextSegmentRequest({}, repHigh).index).to.equal(3);
            expect(firstIndexAfterSwitchBack()).to.equal(3);
        });

        for (const isOverrideFirst of [false, true]) {
            const order = isOverrideFirst ? ' (the override hearing the seek first)' : '';

            it('a second switch within the refetch resumes no further back where the switch is first seen after the seek' +
                order, function () {
                seekTo(33, isOverrideFirst);
                switchOverride.updateDefendedStreamInfo(repHigh);
                switchOverride.getInitRequest({}, repHigh);
                expect(switchOverride.getSegmentRequestForTime({}, repHigh, 33).index).to.equal(3);
                expect(firstIndexAfterSwitchBack()).to.equal(3);
            });

            it('a second switch within the refetch resumes no further back where the switch was seen before the seek' +
                order, function () {
                switchOverride.updateDefendedStreamInfo(repHigh);
                seekTo(33, isOverrideFirst);
                switchOverride.getInitRequest({}, repHigh);
                expect(switchOverride.getSegmentRequestForTime({}, repHigh, 33).index).to.equal(3);
                expect(firstIndexAfterSwitchBack()).to.equal(3);
            });

            // A switch first seen after the seek reads the floors the seek set aside, as one seen before it reads them.
            it('a switch first seen after the seek resumes no further back than a resume before the seek' + order,
                function () {
                    switchOverride.updateDefendedStreamInfo(repHigh);
                    switchOverride.getInitRequest({}, repHigh);
                    expect(switchOverride.getNextSegmentRequest({}, repHigh).index).to.equal(3);
                    seekTo(33, isOverrideFirst);
                    expect(firstIndexAfterSwitchBack()).to.equal(3);
                });

            // A guard: a seek within the plan resumes at its target, the floors from before it aside.
            it('resumes at the target where the seek lies within the plan' + order, function () {
                switchOverride.updateDefendedStreamInfo(repHigh);
                seekTo(4.6, isOverrideFirst);
                switchOverride.getInitRequest({}, repHigh);
                expect(switchOverride.getSegmentRequestForTime({}, repHigh, 4.6).index).to.equal(0);
            });

            // SW-9: a switch that replaces the buffer resumes at the playhead clock, and a seek that comes before
            // that resume takes it over. Past the plan there is no resume to take over, and the stream, its cursor
            // reset by the switch, started the plan again from its first cycle.
            it('goes on from where the plan was where a seek past the plan follows a switch that replaced the buffer' +
                order, function () {
                context._dodgeHandler = dodgeHandlerMock({ getPlayheadClock: () => ({ getTime: () => 10 }) });
                eventBus.trigger(Events.BUFFER_REPLACEMENT_STARTED, { mediaType: 'video', streamId: 'stream-1' },
                    { mediaType: 'video', streamId: 'stream-1' });
                switchOverride.updateDefendedStreamInfo(repHigh);
                switchOverride.getInitRequest({}, repHigh);
                seekTo(33, isOverrideFirst);
                switchOverride.getInitRequest({}, repHigh);
                expect(switchOverride.getSegmentRequestForTime({}, repHigh, 33).index).to.equal(3);
            });

            it('goes on from where the plan was where the switch that replaced the buffer is first seen after a seek ' +
                'past the plan' + order, function () {
                context._dodgeHandler = dodgeHandlerMock({ getPlayheadClock: () => ({ getTime: () => 10 }) });
                eventBus.trigger(Events.BUFFER_REPLACEMENT_STARTED, { mediaType: 'video', streamId: 'stream-1' },
                    { mediaType: 'video', streamId: 'stream-1' });
                seekTo(33, isOverrideFirst);
                switchOverride.updateDefendedStreamInfo(repHigh);
                switchOverride.getInitRequest({}, repHigh);
                expect(switchOverride.getSegmentRequestForTime({}, repHigh, 33).index).to.equal(3);
            });
        }

        // SW-3: a seek that keeps the buffer leaves the plan where it was, and the floors with it. It had set them
        // aside, so a switch first seen just after it walked a further prefetchBursts bursts back where one seen just
        // before it did not.
        it('a switch first seen just after a seek that keeps the buffer resumes no further back than one seen before it',
            function () {
                switchOverride.updateDefendedStreamInfo(repHigh);
                switchOverride.getInitRequest({}, repHigh);
                expect(switchOverride.getNextSegmentRequest({}, repHigh).index).to.equal(3);
                keptSeekTo(14);
                expect(firstIndexAfterSwitchBack()).to.equal(3);
            });

        // A guard: the same switch seen just before the seek.
        it('a switch seen just before a seek that keeps the buffer resumes no further back', function () {
            switchOverride.updateDefendedStreamInfo(repHigh);
            switchOverride.getInitRequest({}, repHigh);
            expect(switchOverride.getNextSegmentRequest({}, repHigh).index).to.equal(3);
            switchOverride.updateDefendedStreamInfo(repLow);
            keptSeekTo(14);
            switchOverride.getInitRequest({}, repLow);
            expect(switchOverride.getNextSegmentRequest({}, repLow).index).to.equal(3);
        });

        for (const isOverrideFirst of [false, true]) {
            const order = isOverrideFirst ? ' (the override hearing the seek first)' : '';

            // After a seek that keeps the buffer, a seek past the plan: a switch seen between the two read no floors,
            // one seen after the second read those the first had set aside.
            it('a switch between a seek that keeps the buffer and a seek past the plan resumes no further back' + order,
                function () {
                    switchOverride.updateDefendedStreamInfo(repHigh);
                    switchOverride.getInitRequest({}, repHigh);
                    expect(switchOverride.getNextSegmentRequest({}, repHigh).index).to.equal(3);
                    keptSeekTo(14);
                    switchOverride.updateDefendedStreamInfo(repLow);
                    seekTo(33, isOverrideFirst);
                    switchOverride.getInitRequest({}, repLow);
                    expect(switchOverride.getSegmentRequestForTime({}, repLow, 33).index).to.equal(3);
                });

            // A guard: the switch seen after the seek past the plan.
            it('a switch after a seek that keeps the buffer and a seek past the plan resumes no further back' + order,
                function () {
                    switchOverride.updateDefendedStreamInfo(repHigh);
                    switchOverride.getInitRequest({}, repHigh);
                    expect(switchOverride.getNextSegmentRequest({}, repHigh).index).to.equal(3);
                    keptSeekTo(14);
                    seekTo(33, isOverrideFirst);
                    expect(firstIndexAfterSwitchBack()).to.equal(3);
                });
        }

        // A guard: with no seek, a switch that replaces the buffer resumes at the playhead clock (SW-9): at 10 s,
        // segment 2, which prefetching resumes two bursts back, not at the cursor's resume (segment 3) or at the real
        // playhead dash.js asks for (21.9 s, segment 5, which resumes at 3 too).
        it('resumes at the playhead clock where no seek follows a switch that replaced the buffer', function () {
            context._dodgeHandler = dodgeHandlerMock({ getPlayheadClock: () => ({ getTime: () => 10 }) });
            eventBus.trigger(Events.BUFFER_REPLACEMENT_STARTED, { mediaType: 'video', streamId: 'stream-1' },
                { mediaType: 'video', streamId: 'stream-1' });
            switchOverride.updateDefendedStreamInfo(repHigh);
            switchOverride.getInitRequest({}, repHigh);
            expect(switchOverride.getSegmentRequestForTime({}, repHigh, 21.9).index).to.equal(0);
        });
    });

    // SW-9: a switch that replaces the buffer keeps the resume it would have had from the outgoing representation's
    // cursor, for a seek past the plan that takes the playhead clock's resume over. That resume names cycles of the
    // representation switched to; a second switch before the clock's resume (ABR's, during the first one's init
    // cycles) read no cursor and kept it, and the seek then set the cursor there in the second representation's
    // plan, whose cycles lie elsewhere: here in the middle of segment 1, where the plan was at segment 3.
    describe('A switch that replaced the buffer, a second switch before its resume, and a seek past the plan', function () {
        let pc, switchOverride, repA, repB, repC;

        function representationFor(label) {
            const representation = makeRepresentation();
            representation.id = label;
            return representation;
        }

        beforeEach(function () {
            pc = {
                getTimeSinceStreamEnd: sinon.stub().returns(0),
                getStreamEndTime: sinon.stub().returns(32),
                getTime: sinon.stub().returns(0),
            };
            switchOverride = DodgeDashHandlerOverride.call(
                { context, parent: mockParent, factory: {} },
                {
                    adapter, eventBus, events: Events,
                    debug: Debug(context).getInstance(),
                    settings: Settings(context).getInstance(),
                    urlUtils: URLUtils(context).getInstance(),
                    segmentsController,
                    baseURLController: objectsHelper.getDummyBaseURLController(),
                    timelineConverter: objectsHelper.getDummyTimelineConverter(),
                    playbackController: pc,
                }
            );
            const whole = Array.from({ length: 8 }, (_, index) => ({ index, buffer: true }));
            // Two cycles a segment: segment i's are cycles 2i and 2i + 1.
            const inPieces = [];
            for (let index = 0; index < 8; index++) {
                inPieces.push({ index, range: '0-999' }, { index, range: '1000-', buffer: true });
            }
            defenseController.addExtendedManifest({
                start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
                streams: [
                    { label: 'rep_a', init: [{ range: '0-855', buffer: true }], data: whole, prefetchBursts: 2 },
                    { label: 'rep_b', init: [{ range: '0-855', buffer: true }], data: whole, prefetchBursts: 2 },
                    { label: 'rep_c', init: [{ range: '0-855', buffer: true }], data: inPieces, prefetchBursts: 2 }
                ]
            });
            segmentsController.getSegmentByTime = sinon.stub().callsFake((r, time) =>
                (time < 32 ? makeSegment(r, Math.floor(time / 4)) : null));
            repA = representationFor('rep_a');
            repB = representationFor('rep_b');
            repC = representationFor('rep_c');
            switchOverride.updateDefendedStreamInfo(repA);
            switchOverride.getInitRequest({}, repA);
            for (let i = 0; i <= 5; i++) {
                switchOverride.getNextSegmentRequest({}, repA);
            }
            // The playhead clock at 10 s, segment 2, which prefetching resumes two bursts back, at segment 0.
            context._dodgeHandler = dodgeHandlerMock({ getPlayheadClock: () => ({ getTime: () => 10 }) });
            eventBus.trigger(Events.BUFFER_REPLACEMENT_STARTED, { mediaType: 'video', streamId: 'stream-1' },
                { mediaType: 'video', streamId: 'stream-1' });
            switchOverride.updateDefendedStreamInfo(repB);
            switchOverride.getInitRequest({}, repB);
            switchOverride.updateDefendedStreamInfo(repC);
            switchOverride.getInitRequest({}, repC);
        });

        afterEach(function () {
            context._dodgeHandler = undefined;
        });

        for (const isOverrideFirst of [false, true]) {
            it('goes on from where the plan was, in the plan of the last representation' +
                (isOverrideFirst ? ' (the override hearing the seek first)' : ''), function () {
                pc.getTime.returns(33);
                if (isOverrideFirst) {
                    eventBus.trigger(MediaPlayerEvents.PLAYBACK_SEEKING, { seekTime: 33 });
                    switchOverride.restartInitCycles(repC, true, 33);
                } else {
                    switchOverride.restartInitCycles(repC, true, 33);
                    eventBus.trigger(MediaPlayerEvents.PLAYBACK_SEEKING, { seekTime: 33 });
                }
                switchOverride.getInitRequest({}, repC);
                const request = switchOverride.getSegmentRequestForTime({}, repC, 33);
                expect([request.index, request.cyclePosition]).to.deep.equal([3, 6]);
            });
        }

        // A guard: with no seek, the stream resumes at the playhead clock, not at the cursor's resume.
        it('resumes at the playhead clock where no seek follows', function () {
            const request = switchOverride.getSegmentRequestForTime({}, repC, 21.9);
            expect([request.index, request.cyclePosition]).to.deep.equal([0, 0]);
        });

        // The resume at the playhead clock finds no cycle where the clock lies outside the plan (here past its end),
        // and dash.js asks again; nothing can take the clock's resume over from there, so a switch before it asks
        // again reads no floors of the resume the switch that replaced the buffer had kept for that, and the
        // stream resumes for the time dash.js asks for (9 s, segment 2, two bursts back: segment 0).
        it('keeps nothing of the replaced switch\'s resume once the resume at the playhead clock has been tried', function () {
            context._dodgeHandler = dodgeHandlerMock({ getPlayheadClock: () => ({ getTime: () => 40 }) });
            expect(switchOverride.getSegmentRequestForTime({}, repC, 9)).to.be.null; // jshint ignore:line
            switchOverride.updateDefendedStreamInfo(repA);
            switchOverride.getInitRequest({}, repA);
            expect(switchOverride.getSegmentRequestForTime({}, repA, 9).index).to.equal(0);
        });
    });

    // A plan generated during playback, at a seek of the viewer's that clears the buffer (SW-11, SW-12, END-13).
    describe('A progressive plan at a seek that clears the buffer', function () {
        let pc, progOverride;

        beforeEach(function () {
            pc = {
                getTimeSinceStreamEnd: sinon.stub().returns(0),
                getStreamEndTime: sinon.stub().returns(12),
                getTime: sinon.stub().returns(0),
            };
            progOverride = DodgeDashHandlerOverride.call(
                { context, parent: mockParent, factory: {} },
                {
                    adapter, eventBus, events: Events,
                    debug: Debug(context).getInstance(),
                    settings: Settings(context).getInstance(),
                    urlUtils: URLUtils(context).getInstance(),
                    segmentsController,
                    baseURLController: objectsHelper.getDummyBaseURLController(),
                    timelineConverter: objectsHelper.getDummyTimelineConverter(),
                    playbackController: pc,
                }
            );
            defenseController.addExtendedManifest({
                start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
                streams: [{ label: 'rep0', progressive: true, init: [{ range: '0-855', buffer: true }],
                    data: [{ index: 0, buffer: true }, { index: 1, buffer: true }] }]
            });
            progOverride.updateDefendedStreamInfo(rep);
            progOverride.getInitRequest({}, rep);
            progOverride.getNextSegmentRequest({}, rep);
            segmentsController.getSegmentByTime = sinon.stub().callsFake((r, time) =>
                (time < 8 ? makeSegment(r, Math.floor(time / 4)) : null));
        });

        // Once finalized, the plan's end is known: a target at it or past it goes on with the plan, as in a plan
        // generated before playback, where it fetched nothing and had dash.js seek back from the end as the viewer's.
        it('after finalizeStream, takes a target at the plan\'s end for the end of the stream', function () {
            defenseController.finalizeStream('rep0', 0, [{ index: 1, padding: true, buffer: true }]);
            pc.getTime.returns(12);
            progOverride.restartInitCycles(rep, true);
            progOverride.getInitRequest({}, rep);

            const request = progOverride.getSegmentRequestForTime({}, rep, 12);
            expect(request).to.exist; // jshint ignore:line
            expect(request.index).to.equal(1);
        });

        it('after finalizeStream and every cycle requested, takes a target at the plan\'s end for past the finished plan', function () {
            defenseController.finalizeStream('rep0', 0, [{ index: 1, padding: true, buffer: true }]);
            expect(progOverride.isPastFinishedPlan(rep, 12)).to.be.false; // jshint ignore:line
            while (progOverride.getNextSegmentRequest({}, rep)) { /* the whole plan */ }

            expect(progOverride.isPastFinishedPlan(rep, 12)).to.be.true; // jshint ignore:line
        });

        // Until then a target past what has been generated waits for it, and the retry is for the same target, even
        // where dash.js has marked playback ended there.
        it('while progressive, retries for the target once the plan is generated that far', function () {
            pc.getTime.returns(11);
            pc.getTimeSinceStreamEnd.returns(0.5);
            segmentsController.getSegmentByTime = sinon.stub().callsFake((r, time) => makeSegment(r, Math.floor(time / 4)));
            progOverride.restartInitCycles(rep, true);
            progOverride.getInitRequest({}, rep);

            expect(progOverride.getSegmentRequestForTime({}, rep, 11)).to.be.null; // jshint ignore:line
            defenseController.appendDataCycles('rep0', 0, [{ index: 2, buffer: true }]);
            const request = progOverride.getSegmentRequestForTime({}, rep, 11);
            expect(request).to.exist; // jshint ignore:line
            expect(request.index).to.equal(2);
        });
    });

    // SegmentBase / byte-range content (WebM, single-file MP4)

    describe('SegmentBase (byte-range) content', function () {

        let segBaseRep, segBaseOverride, segBaseSegmentsController;

        function makeSegmentBaseSegment(rep, index) {
            return {
                index,
                media: null, // SegmentBase: no per-segment URL
                presentationStartTime: index * 4,
                duration: 4,
                representation: rep,
                replacementNumber: index,
                replacementTime: 0,
                mediaRange: (index * 100000) + '-' + ((index + 1) * 100000 - 1), // byte range in monolithic file
                availabilityStartTime: 0,
                availabilityEndTime: Infinity,
                wallStartTime: 0,
                mediaStartTime: 0
            };
        }

        function makeSegmentBaseRepresentation() {
            return {
                id: 'rep0',
                index: 0,
                bandwidth: 1000000,
                initialization: null, // SegmentBase: init comes from BaseURL + range
                segmentInfoType: 'SegmentBase',
                segmentDuration: 4,
                timescale: 1,
                range: '0-855', // init segment byte range
                path: '',
                mediaInfo: { type: 'video', streamInfo: { id: 'stream-1' } },
                adaptation: {
                    index: 0,
                    period: { index: 0, start: 0, duration: 100 }
                }
            };
        }

        function makeSegmentBaseManifest() {
            return {
                start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
                streams: [{
                    label: 'rep0',
                    init: [{ range: '0-400' }, { range: '401-855' }],
                    data: [
                        { index: 0, buffer: false },
                        { index: 1, buffer: true },
                        { index: 2, padding: true },
                    ]
                }]
            };
        }

        beforeEach(function () {
            segBaseRep = makeSegmentBaseRepresentation();

            segBaseSegmentsController = {
                getSegmentByIndex: sinon.stub().callsFake((r, idx) => makeSegmentBaseSegment(r, idx)),
                getSegmentByTime: sinon.stub().callsFake((r, time) => {
                    const idx = Math.floor(time / 4);
                    return makeSegmentBaseSegment(r, idx);
                }),
            };

            const segBaseURLController = {
                resolve: () => ({
                    url: 'https://example.com/video.webm',
                    serviceLocation: 'example.com',
                    queryParams: {}
                })
            };

            segBaseOverride = DodgeDashHandlerOverride.call(
                { context, parent: mockParent, factory: {} },
                {
                    eventBus,
                    adapter,
                    debug: Debug(context).getInstance(),
                    settings: Settings(context).getInstance(),
                    urlUtils: URLUtils(context).getInstance(),
                    segmentsController: segBaseSegmentsController,
                    baseURLController: segBaseURLController,
                    timelineConverter: objectsHelper.getDummyTimelineConverter(),
                    playbackController: {
                        getTimeSinceStreamEnd: sinon.stub().returns(0),
                        getStreamEndTime: sinon.stub().returns(100),
                    },
                }
            );
        });

        it('getInitRequest() resolves URL from BaseURL when initialization is null', function () {
            defenseController.addExtendedManifest(makeSegmentBaseManifest());
            segBaseOverride.updateDefendedStreamInfo(segBaseRep);
            const request = segBaseOverride.getInitRequest({}, segBaseRep);
            expect(request).to.exist; // jshint ignore:line
            expect(request.url).to.equal('https://example.com/video.webm');
            expect(request.range).to.equal('0-400');
            expect(request.partial).to.be.true; // jshint ignore:line
            expect(request.originalRange).to.equal('0-855');
        });

        it('getInitRequest() full init cycle uses representation.range when no explicit range', function () {
            const manifest = makeSegmentBaseManifest();
            manifest.streams[0].init = [{}]; // single init cycle, no range
            defenseController.addExtendedManifest(manifest);
            segBaseOverride.updateDefendedStreamInfo(segBaseRep);
            const request = segBaseOverride.getInitRequest({}, segBaseRep);
            expect(request).to.exist; // jshint ignore:line
            expect(request.range).to.equal('0-855'); // falls back to representation.range
            expect(request.partial).to.be.false; // jshint ignore:line
            expect(request.full).to.be.true; // jshint ignore:line
        });

        it('getNextSegmentRequest() produces correct URL and byte range for SegmentBase', function () {
            defenseController.addExtendedManifest(makeSegmentBaseManifest());
            segBaseOverride.updateDefendedStreamInfo(segBaseRep);
            // Consume init cycles first.
            segBaseOverride.getInitRequest({}, segBaseRep);
            segBaseOverride.getInitRequest({}, segBaseRep);
            // First data cycle.
            const request = segBaseOverride.getNextSegmentRequest({}, segBaseRep);
            expect(request).to.exist; // jshint ignore:line
            expect(request.url).to.equal('https://example.com/video.webm');
            // No cycle.range override, so uses segment.mediaRange.
            expect(request.range).to.equal('0-99999');
            expect(request.originalRange).to.equal('0-99999');
            expect(request.partial).to.be.false; // jshint ignore:line
        });

        it('getNextSegmentRequest() with cycle.range overrides segment.mediaRange', function () {
            const manifest = makeSegmentBaseManifest();
            manifest.streams[0].data[0] = { index: 0, range: '0-50000', buffer: false };
            defenseController.addExtendedManifest(manifest);
            segBaseOverride.updateDefendedStreamInfo(segBaseRep);
            segBaseOverride.getInitRequest({}, segBaseRep);
            segBaseOverride.getInitRequest({}, segBaseRep);
            const request = segBaseOverride.getNextSegmentRequest({}, segBaseRep);
            expect(request).to.exist; // jshint ignore:line
            expect(request.range).to.equal('0-50000');
            expect(request.originalRange).to.equal('0-99999');
            expect(request.partial).to.be.true; // jshint ignore:line
        });

        it('getNextSegmentRequest() URL has padding query parameter', function () {
            defenseController.addExtendedManifest(makeSegmentBaseManifest());
            segBaseOverride.updateDefendedStreamInfo(segBaseRep);
            segBaseOverride.getInitRequest({}, segBaseRep);
            segBaseOverride.getInitRequest({}, segBaseRep);
            const request = segBaseOverride.getNextSegmentRequest({}, segBaseRep);
            expect(request).to.exist; // jshint ignore:line
            expect(request.queryParams).to.have.property('padding');
            expect(request.queryParams.padding).to.be.a('string');
            expect(request.queryParams.padding.length).to.be.greaterThan(0);
        });

        it('getSegmentRequestForTime() works with SegmentBase segments', function () {
            defenseController.addExtendedManifest(makeSegmentBaseManifest());
            segBaseOverride.updateDefendedStreamInfo(segBaseRep);
            const request = segBaseOverride.getSegmentRequestForTime({}, segBaseRep, 0);
            expect(request).to.exist; // jshint ignore:line
            expect(request.url).to.equal('https://example.com/video.webm');
            expect(request.range).to.equal('0-99999');
        });

        it('getNextSegmentRequest() sets full/buffer/trail flags correctly for SegmentBase', function () {
            defenseController.addExtendedManifest(makeSegmentBaseManifest());
            segBaseOverride.updateDefendedStreamInfo(segBaseRep);
            segBaseOverride.getInitRequest({}, segBaseRep);
            segBaseOverride.getInitRequest({}, segBaseRep);
            const r0 = segBaseOverride.getNextSegmentRequest({}, segBaseRep); // cycle 0
            expect(r0.full).to.be.true; // jshint ignore:line
            expect(r0.buffer).to.be.false; // jshint ignore:line
            expect(r0.trail).to.be.false; // jshint ignore:line
            const r1 = segBaseOverride.getNextSegmentRequest({}, segBaseRep); // cycle 1
            expect(r1.full).to.be.true; // jshint ignore:line
            expect(r1.buffer).to.be.true; // jshint ignore:line
            expect(r1.trail).to.be.false; // jshint ignore:line
            const r2 = segBaseOverride.getNextSegmentRequest({}, segBaseRep); // cycle 2, trailing
            expect(r2.trail).to.be.true; // jshint ignore:line
            expect(r2.padding).to.be.true; // jshint ignore:line
        });

        it('fallback to parent when no defense is active on SegmentBase representation', function () {
            // No extended manifest loaded.
            const result = segBaseOverride.getNextSegmentRequest({}, segBaseRep);
            expect(mockParent.getNextSegmentRequest.calledOnce).to.be.true; // jshint ignore:line
            expect(result).to.deep.equal({ parentNext: true });
        });
    });

    // SegmentTimeline

    // SegmentsController routes SegmentTimeline to a getter that takes no index
    // at all: it reads the fourth argument (`lastSegment`) and returns the
    // segment after it. These tests therefore drive a real SegmentsController
    // and a real TimelineSegmentsGetter rather than the stubbed controller the
    // rest of this file uses, because a stub cannot reproduce that dispatch.

    describe('SegmentTimeline content', function () {

        // Six segments, deliberately non-uniform: indices 0-2 and 4-5 run
        // 360360/90000 = 4.004s, index 3 runs 180180/90000 = 2.002s. Anything
        // that converts an index to a time by multiplication fails here.
        const TIMELINE_S = [
            { 't': 0, 'd': 360360, 'r': 2 },
            { 'd': 180180 },
            { 'd': 360360, 'r': 1 }
        ];
        const LONG_DURATION = 360360 / 90000;
        const SHORT_DURATION = 180180 / 90000;

        // Segment start times in timescale units, for $Time$ expansion.
        const START_TIMES = [0, 360360, 720720, 1081080, 1261260, 1621620];

        let timelineRep, timelineOverride;

        function makeTimelineRepresentation() {
            const rep = new VoHelper().getDummyRepresentation(Constants.VIDEO);
            rep.id = 'rep0';
            rep.index = 0;
            rep.path = '';
            rep.timescale = 90000;
            rep.segmentInfoType = DashConstants.SEGMENT_TIMELINE;
            rep.segments = null;
            rep.presentationTimeOffset = 0;
            rep.mediaInfo = { type: 'video', streamInfo: { id: 'stream-1' } };
            rep.SegmentTemplate = {
                'timescale': 90000,
                'initialization': 'init-$RepresentationID$.m4s',
                'SegmentTimeline': { 'S': TIMELINE_S },
                'media': 'seg-$RepresentationID$-$Time$.m4s'
            };
            // The getter reads the timeline back off the manifest tree.
            rep.adaptation.period.mpd.manifest.Period[0].AdaptationSet[0].Representation[0] = rep;
            rep.adaptation.period.mpd.maxSegmentDuration = 5;
            rep.adaptation.period.start = 0;
            rep.adaptation.period.duration = 100;
            return rep;
        }

        function makeTimelineManifest(data) {
            return {
                start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
                streams: [{
                    label: 'rep0',
                    init: [{}],
                    data: data
                }]
            };
        }

        beforeEach(function () {
            timelineRep = makeTimelineRepresentation();

            const timelineConverter = TimelineConverter(context).getInstance();
            timelineConverter.initialize();

            const realSegmentsController = SegmentsController(context).create({
                dashConstants: DashConstants,
                timelineConverter: timelineConverter,
                type: Constants.VIDEO,
                segmentBaseController: {},
            });
            realSegmentsController.initialize(false);

            timelineOverride = DodgeDashHandlerOverride.call(
                { context, parent: mockParent, factory: {} },
                {
                    eventBus,
                    adapter,
                    debug: Debug(context).getInstance(),
                    settings: Settings(context).getInstance(),
                    urlUtils: URLUtils(context).getInstance(),
                    segmentsController: realSegmentsController,
                    baseURLController: {
                        resolve: () => ({
                            url: 'https://example.com/',
                            serviceLocation: 'example.com',
                            queryParams: {}
                        })
                    },
                    timelineConverter: timelineConverter,
                    playbackController: {
                        getTimeSinceStreamEnd: sinon.stub().returns(0),
                        getStreamEndTime: sinon.stub().returns(100),
                    },
                }
            );
        });

        it('a cycle that jumps forward resolves to that segment index', function () {
            defenseController.addExtendedManifest(makeTimelineManifest([
                { index: 0, buffer: true },
                { index: 3, buffer: true },
            ]));
            timelineOverride.updateDefendedStreamInfo(timelineRep);

            const r0 = timelineOverride.getNextSegmentRequest({}, timelineRep);
            const r3 = timelineOverride.getNextSegmentRequest({}, timelineRep);

            expect(r0.index).to.equal(0);
            expect(r3.index).to.equal(3);
            // $Time$ expansion proves these are genuinely different segments.
            expect(r0.url).to.include('-' + START_TIMES[0] + '.m4s');
            expect(r3.url).to.include('-' + START_TIMES[3] + '.m4s');
        });

        it('a cycle that jumps backward resolves to the earlier segment index', function () {
            defenseController.addExtendedManifest(makeTimelineManifest([
                { index: 3, buffer: true },
                { index: 5, buffer: true },
                { index: 3, buffer: true },
            ]));
            timelineOverride.updateDefendedStreamInfo(timelineRep);

            const first = timelineOverride.getNextSegmentRequest({}, timelineRep);
            const forward = timelineOverride.getNextSegmentRequest({}, timelineRep);
            const back = timelineOverride.getNextSegmentRequest({}, timelineRep);

            expect(first.index).to.equal(3);
            expect(forward.index).to.equal(5);
            expect(back.index).to.equal(3);
            expect(back.url).to.include('-' + START_TIMES[3] + '.m4s');
        });

        it('a padding cycle repeating an earlier index resolves to that segment', function () {
            defenseController.addExtendedManifest(makeTimelineManifest([
                { index: 4, buffer: true },
                { index: 2, padding: true },
                { index: 5, buffer: true },
            ]));
            timelineOverride.updateDefendedStreamInfo(timelineRep);

            const r4 = timelineOverride.getNextSegmentRequest({}, timelineRep);
            const pad = timelineOverride.getNextSegmentRequest({}, timelineRep);
            const r5 = timelineOverride.getNextSegmentRequest({}, timelineRep);

            expect(r4.index).to.equal(4);
            expect(pad.index).to.equal(2);
            expect(pad.padding).to.be.true; // jshint ignore:line
            expect(r5.index).to.equal(5);
        });

        it('representation.segmentDuration tracks the resolved segment, including on repeat lookups', function () {
            defenseController.addExtendedManifest(makeTimelineManifest([
                { index: 3, buffer: true },
                { index: 0, buffer: true },
            ]));
            timelineOverride.updateDefendedStreamInfo(timelineRep);

            timelineOverride.getNextSegmentRequest({}, timelineRep); // index 3, the short segment
            expect(timelineRep.segmentDuration).to.be.closeTo(SHORT_DURATION, 1e-9);

            timelineOverride.getNextSegmentRequest({}, timelineRep); // index 0, already resolved
            expect(timelineRep.segmentDuration).to.be.closeTo(LONG_DURATION, 1e-9);
        });
        
        it('representation.segmentDuration tracks the resolved segment when a cycle repeats the last index', function () {
            defenseController.addExtendedManifest(makeTimelineManifest([
                { index: 0 },
                { index: 3, padding: true },
                { index: 0, buffer: true },
            ]));
            timelineOverride.updateDefendedStreamInfo(timelineRep);

            timelineOverride.getNextSegmentRequest({}, timelineRep); // index 0, long
            timelineOverride.getNextSegmentRequest({}, timelineRep); // index 3, short, padding
            expect(timelineRep.segmentDuration).to.be.closeTo(SHORT_DURATION, 1e-9);

            const repeat = timelineOverride.getNextSegmentRequest({}, timelineRep);

            expect(repeat.index).to.equal(0);
            expect(timelineRep.segmentDuration).to.be.closeTo(LONG_DURATION, 1e-9);
        });

        it('an index past the end of the timeline stalls without advancing', function () {
            defenseController.addExtendedManifest(makeTimelineManifest([
                { index: 99, buffer: true },
            ]));
            timelineOverride.updateDefendedStreamInfo(timelineRep);

            expect(timelineOverride.getNextSegmentRequest({}, timelineRep)).to.be.null; // jshint ignore:line
            expect(timelineOverride.getLastSegment()).to.be.null; // jshint ignore:line
            // The same cycle is retried rather than skipped.
            expect(timelineOverride.getNextSegmentRequest({}, timelineRep)).to.be.null; // jshint ignore:line
        });

        it('an index that does not resolve stalls the stream at once', function () {
            const recordStall = sinon.spy();
            context._dodgeHandler = dodgeHandlerMock({ recordStall });

            defenseController.addExtendedManifest(makeTimelineManifest([
                { index: 99, buffer: true },
            ]));
            timelineOverride.updateDefendedStreamInfo(timelineRep);

            expect(timelineOverride.getNextSegmentRequest({}, timelineRep)).to.be.null; // jshint ignore:line

            expect(recordStall.calledOnce, 'Expected the stream to be recorded as stalled').to.be.true; // jshint ignore:line
            expect(recordStall.firstCall.args[0]).to.equal('stream-1');
            expect(recordStall.firstCall.args[1]).to.equal('video');
        });

        // The same through the DodgeHandler the player registers: the stall is
        // recorded where the schedule override reads it, so nothing of this stream
        // is scheduled again (STALL-5), and the other media types run on.
        it('an index that does not resolve stalls the stream for good, through the player\'s DodgeHandler', function () {
            const handler = DodgeHandler(context).create({
                eventBus,
                events: Events,
                settings: Settings(context).getInstance(),
                streamController: streamControllerMock(),
                mediaPlayer: mediaPlayerMock(context)
            });
            context._dodgeHandler = handler;
            try {
                defenseController.addExtendedManifest(makeTimelineManifest([
                    { index: 99, buffer: true },
                ]));
                timelineOverride.updateDefendedStreamInfo(timelineRep);

                expect(timelineOverride.getNextSegmentRequest({}, timelineRep)).to.be.null; // jshint ignore:line
                expect(handler.isStalled('stream-1', 'video')).to.be.true; // jshint ignore:line
                expect(handler.isStalled('stream-1', 'audio')).to.be.false; // jshint ignore:line

                const schedule = DodgeScheduleControllerOverride.call(
                    {
                        context,
                        parent: { _shouldClearScheduleTimer: () => false, startScheduleTimer: () => {} },
                        factory: {}
                    },
                    { streamInfo: { id: 'stream-1' }, type: 'video', settings: Settings(context).getInstance() }
                );
                expect(schedule._shouldClearScheduleTimer()).to.be.true; // jshint ignore:line
            } finally {
                handler.reset();
            }
        });

    });

    describe('_generateInitRequest construction', function () {

        it('SegmentTemplate init: request has correct type, mediaType, and representation', function () {
            defenseController.addExtendedManifest({
                start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
                streams: [{
                    label: 'rep0',
                    init: [{ range: '0-855', buffer: true }],
                    data: [{ index: 0, buffer: true }]
                }]
            });
            override.updateDefendedStreamInfo(rep);

            const request = override.getInitRequest({}, rep);
            expect(request).to.exist; // jshint ignore:line
            expect(request.type).to.equal('InitializationSegment');
            expect(request.mediaType).to.equal('video');
            expect(request.representation.id).to.equal('rep0');
        });

        it('init cycle with range override: sets request.range and partial = true', function () {
            defenseController.addExtendedManifest({
                start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
                streams: [{
                    label: 'rep0',
                    init: [{ range: '100-200', buffer: true }],
                    data: [{ index: 0, buffer: true }]
                }]
            });
            override.updateDefendedStreamInfo(rep);

            const request = override.getInitRequest({}, rep);
            expect(request.range).to.equal('100-200');
            expect(request.partial).to.be.true; // jshint ignore:line
        });

        it('init cycle without range: uses representation.range and partial = false', function () {
            defenseController.addExtendedManifest({
                start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
                streams: [{
                    label: 'rep0',
                    init: [{ buffer: true }],
                    data: [{ index: 0, buffer: true }]
                }]
            });
            override.updateDefendedStreamInfo(rep);

            const request = override.getInitRequest({}, rep);
            expect(request.range).to.equal(rep.range); // null for SegmentTemplate
            expect(request.partial).to.be.false; // jshint ignore:line
        });

        it('SegmentBase init (initialization = null): still returns a valid request', function () {
            const segBaseRep = Object.assign({}, rep, {
                initialization: null,
                segmentInfoType: 'SegmentBase',
                range: '0-855',
            });

            const segBaseURLController = {
                resolve: () => ({ url: 'https://example.com/video.webm', serviceLocation: 'example.com', queryParams: {} })
            };
            const segBaseOverride = DodgeDashHandlerOverride.call(
                { context, parent: mockParent, factory: {} },
                {
                    eventBus,
                    adapter,
                    debug: Debug(context).getInstance(),
                    settings: Settings(context).getInstance(),
                    urlUtils: URLUtils(context).getInstance(),
                    segmentsController,
                    baseURLController: segBaseURLController,
                    timelineConverter: objectsHelper.getDummyTimelineConverter(),
                    playbackController: {
                        getTimeSinceStreamEnd: sinon.stub().returns(0),
                        getStreamEndTime: sinon.stub().returns(100)
                    },
                }
            );

            defenseController.addExtendedManifest({
                start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
                streams: [{
                    label: 'rep0',
                    init: [{ range: '0-855', buffer: true }],
                    data: [{ index: 0, buffer: true }]
                }]
            });
            segBaseOverride.updateDefendedStreamInfo(segBaseRep);

            const request = segBaseOverride.getInitRequest({}, segBaseRep);
            expect(request).to.exist; // jshint ignore:line
            expect(request.type).to.equal('InitializationSegment');
        });

        it('init cycle with padding flag: sets request.padding = true', function () {
            defenseController.addExtendedManifest({
                start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
                streams: [{
                    label: 'rep0',
                    init: [
                        { range: '0-855', padding: true },
                        { buffer: true }
                    ],
                    data: [{ index: 0, buffer: true }]
                }]
            });
            override.updateDefendedStreamInfo(rep);

            const request = override.getInitRequest({}, rep);
            expect(request.padding).to.be.true; // jshint ignore:line
        });
    });

    describe('_getRequestForSegment construction', function () {

        it('data request has correct type and mediaType', function () {
            defenseController.addExtendedManifest(makeManifest());
            override.updateDefendedStreamInfo(rep);

            const request = override.getNextSegmentRequest({}, rep); // cycle 0
            expect(request).to.exist; // jshint ignore:line
            expect(request.type).to.equal('MediaSegment');
            expect(request.mediaType).to.equal('video');
        });

        it('null segment returns null', function () {
            segmentsController.getSegmentByIndex.returns(null);
            defenseController.addExtendedManifest(makeManifest());
            override.updateDefendedStreamInfo(rep);

            const request = override.getNextSegmentRequest({}, rep);
            expect(request).to.be.null; // jshint ignore:line
        });

        it('SegmentBase data request (segment.media = null): still returns valid request', function () {
            const segBaseRep = Object.assign({}, rep, {
                initialization: null,
                segmentInfoType: 'SegmentBase',
                range: '0-855',
            });

            const segBaseURLController = {
                resolve: () => ({ url: 'https://example.com/video.webm', serviceLocation: 'example.com', queryParams: {} })
            };
            const segBaseSegCtrl = {
                getSegmentByIndex: sinon.stub().callsFake((r, idx) => ({
                    index: idx,
                    media: null,
                    presentationStartTime: idx * 4,
                    duration: 4,
                    representation: r,
                    replacementNumber: idx,
                    replacementTime: 0,
                    mediaRange: '856-999',
                    availabilityStartTime: 0,
                    availabilityEndTime: Infinity,
                    wallStartTime: 0,
                    mediaStartTime: 0,
                })),
                getSegmentByTime: sinon.stub().returns(null),
            };
            const segBaseOverride = DodgeDashHandlerOverride.call(
                { context, parent: mockParent, factory: {} },
                {
                    eventBus,
                    adapter,
                    debug: Debug(context).getInstance(),
                    settings: Settings(context).getInstance(),
                    urlUtils: URLUtils(context).getInstance(),
                    segmentsController: segBaseSegCtrl,
                    baseURLController: segBaseURLController,
                    timelineConverter: objectsHelper.getDummyTimelineConverter(),
                    playbackController: {
                        getTimeSinceStreamEnd: sinon.stub().returns(0),
                        getStreamEndTime: sinon.stub().returns(100)
                    },
                }
            );

            defenseController.addExtendedManifest({
                start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
                streams: [{
                    label: 'rep0',
                    init: [{ range: '0-855', buffer: true }],
                    data: [{ index: 0, buffer: true }]
                }]
            });
            segBaseOverride.updateDefendedStreamInfo(segBaseRep);

            const request = segBaseOverride.getNextSegmentRequest({}, segBaseRep);
            expect(request).to.exist; // jshint ignore:line
            expect(request.type).to.equal('MediaSegment');
        });

        it('homeRepresentation provided: sets homeRepresentationId on request', function () {
            const siblings = [
                Object.assign({}, rep, { id: 'rep_low', bandwidth: 250000, initialization: 'https://example.com/init_low.m4s', mediaInfo: rep.mediaInfo, adaptation: rep.adaptation }),
                rep
            ];
            adapter.getVoRepresentations.withArgs(rep.mediaInfo).returns(siblings);

            defenseController.addExtendedManifest({
                start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
                streams: [{
                    label: 'rep0',
                    init: [{ range: '0-855', buffer: true }, { quality: 'rep_low', range: '0-855', buffer: true }],
                    data: [{ index: 0, quality: 'rep_low', buffer: true }]
                }]
            });
            override.updateDefendedStreamInfo(rep);

            const request = override.getNextSegmentRequest({}, rep);
            expect(request).to.exist; // jshint ignore:line
            expect(request.homeRepresentationId).to.equal('rep0');
        });

        it('no homeRepresentation: homeRepresentationId not set', function () {
            defenseController.addExtendedManifest(makeManifest());
            override.updateDefendedStreamInfo(rep);

            const request = override.getNextSegmentRequest({}, rep);
            expect(request).to.exist; // jshint ignore:line
            expect(request.homeRepresentationId).to.be.undefined; // jshint ignore:line
        });

        it('data request with range override: sets range and partial = true', function () {
            defenseController.addExtendedManifest({
                start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
                streams: [{
                    label: 'rep0',
                    init: [{ range: '0-855', buffer: true }],
                    data: [{ index: 0, range: '100-200', buffer: true }]
                }]
            });
            override.updateDefendedStreamInfo(rep);

            const request = override.getNextSegmentRequest({}, rep);
            expect(request.range).to.equal('100-200');
            expect(request.partial).to.be.true; // jshint ignore:line
        });
    });

    describe('Media URL token expansion', function () {

        // ListSegmentsGetter overwrites segment.media with the raw SegmentURL@media
        // after getIndexBasedSegment() has run, and never passes mediaUrl, so a
        // SegmentList segment reaches the handler with its tokens unexpanded. These
        // segments reproduce that shape; the handler's own pass is what resolves them.
        function segmentWithRawMedia(media, extra) {
            return Object.assign({
                index: 0,
                media,
                mediaUrl: undefined,
                presentationStartTime: 0,
                duration: 4,
                representation: rep,
                replacementNumber: 0,
                replacementTime: 0,
                mediaRange: null,
                availabilityStartTime: 0,
                availabilityEndTime: Infinity,
                wallStartTime: 0,
                mediaStartTime: 0
            }, extra || {});
        }

        function urlFor(media, extra) {
            segmentsController.getSegmentByIndex.callsFake(
                () => segmentWithRawMedia(media, extra));
            defenseController.addExtendedManifest(makeManifest());
            override.updateDefendedStreamInfo(rep);

            const request = override.getNextSegmentRequest({}, rep);
            expect(request).to.exist; // jshint ignore:line
            return request.url;
        }

        it('SegmentList media carrying $RepresentationID$ is expanded', function () {
            expect(urlFor('https://example.com/seg_$RepresentationID$.m4s'))
                .to.contain('/seg_rep0.m4s');
        });

        it('$Bandwidth$ is expanded from the representation', function () {
            expect(urlFor('https://example.com/seg_$Bandwidth$.m4s'))
                .to.contain('/seg_1000000.m4s');
        });

        it('$SubNumber$ is expanded from segment.replacementSubNumber', function () {
            expect(urlFor('https://example.com/seg_$Number$_$SubNumber$.m4s',
                { replacementNumber: 4, replacementSubNumber: 3 }))
                .to.contain('/seg_4_3.m4s');
        });

        it('$$ is a literal dollar, not the start of a token', function () {
            // Per the DASH URI template rules $$ escapes a literal '$', so this
            // names a file called seg$Number$.m4s rather than a $Number$ template.
            expect(urlFor('https://example.com/seg$$Number$$.m4s',
                { replacementNumber: 7 }))
                .to.contain('/seg$Number$.m4s');
        });

        it('a format tag zero-pads the substituted value', function () {
            expect(urlFor('https://example.com/seg_$Number%05d$.m4s',
                { replacementNumber: 7 }))
                .to.contain('/seg_00007.m4s');
        });

        it('a token with no corresponding value is left intact', function () {
            expect(urlFor('https://example.com/seg_$Time$.m4s',
                { replacementTime: undefined }))
                .to.contain('/seg_$Time$.m4s');
        });
    });
    describe('SegmentTemplate with @k (partial segments)', function () {

        // SegmentsController forwards the subNumber argument only on the
        // SegmentTemplate branch, and TemplateSegmentsGetter keeps any value
        // below @k as-is. Vanilla DashHandler passes NaN to mean "not a partial
        // segment request", which the getter turns into subNumber 0.
        function makeKRepresentation(k) {
            const r = new VoHelper().getDummyRepresentation(Constants.VIDEO);
            r.id = 'rep0';
            r.index = 0;
            r.path = '';
            r.timescale = 90000;
            r.segmentInfoType = DashConstants.SEGMENT_TEMPLATE;
            r.segments = null;
            r.segmentDuration = 4;
            r.presentationTimeOffset = 0;
            r.startNumber = 1;
            r.mediaInfo = { type: 'video', streamInfo: { id: 'stream-1' } };
            r.SegmentTemplate = {
                'timescale': 90000,
                'initialization': 'init-$RepresentationID$.m4s',
                'media': 'seg-$Number$-$SubNumber$.m4s',
                'k': k
            };
            r.adaptation.period.mpd.manifest.Period[0].AdaptationSet[0].Representation[0] = r;
            r.adaptation.period.start = 0;
            r.adaptation.period.duration = 100;
            return r;
        }

        function requestWithK(k) {
            const kRep = makeKRepresentation(k);
            const tc = TimelineConverter(context).getInstance();
            tc.initialize();
            const realCtrl = SegmentsController(context).create({
                dashConstants: DashConstants,
                timelineConverter: tc,
                type: Constants.VIDEO,
                segmentBaseController: {},
            });
            realCtrl.initialize(false);
            const kOverride = DodgeDashHandlerOverride.call(
                { context, parent: mockParent, factory: {} },
                {
                    eventBus,
                    adapter,
                    debug: Debug(context).getInstance(),
                    settings: Settings(context).getInstance(),
                    urlUtils: URLUtils(context).getInstance(),
                    segmentsController: realCtrl,
                    baseURLController: {
                        resolve: () => ({ url: 'https://example.com/', serviceLocation: 'example.com', queryParams: {} })
                    },
                    timelineConverter: tc,
                    playbackController: {
                        getTimeSinceStreamEnd: sinon.stub().returns(0),
                        getStreamEndTime: sinon.stub().returns(100),
                    },
                }
            );
            defenseController.addExtendedManifest({
                start: { mpd: '<MPD/>', base_uri: 'https://example.com/' },
                streams: [{ label: 'rep0', init: [{}], data: [{ index: 0, buffer: true }] }]
            });
            kOverride.updateDefendedStreamInfo(kRep);
            return kOverride.getNextSegmentRequest({}, kRep);
        }

        it('@k present: $SubNumber$ resolves to the first partial segment', function () {
            expect(requestWithK(4).url).to.contain('/seg-1-0.m4s');
        });

        it('@k present: the request starts at the segment start, not before it', function () {
            expect(requestWithK(4).startTime).to.equal(0);
        });

        it('@k = 1: still resolves to partial segment 0', function () {
            const request = requestWithK(1);
            expect(request.url).to.contain('/seg-1-0.m4s');
            expect(request.startTime).to.equal(0);
        });

        it('@k absent: the full-segment path is used and start time is unchanged', function () {
            expect(requestWithK(undefined).startTime).to.equal(0);
        });
    });
});
