import PlaybackController from '../../../../src/streaming/controllers/PlaybackController.js';
import Events from '../../../../src/core/events/Events.js';
import EventBus from '../../../../src/core/EventBus.js';
import Settings from '../../../../src/core/Settings.js';
import VideoModelMock from '../../mocks/VideoModelMock.js';
import DashMetricsMock from '../../mocks/DashMetricsMock.js';
import StreamControllerMock from '../../mocks/StreamControllerMock.js';
import StreamMock from '../../mocks/StreamMock.js';
import URIFragmentModelMock from '../../mocks/URIFragmentModelMock.js';
import AdapterMock from '../../mocks/AdapterMock.js';
import ServiceDescriptionController from '../../../../src/dash/controllers/ServiceDescriptionController.js';
import MetricsConstants from '../../../../src/streaming/constants/MetricsConstants.js';

import {expect} from 'chai';
const context = {};
import sinon from 'sinon';

const eventBus = EventBus(context).getInstance();

describe('PlaybackController', function () {

    let playbackController,
        serviceDescriptionController,
        videoModelMock,
        dashMetricsMock,
        streamMock,
        streamControllerMock,
        uriFragmentModelMock,
        adapterMock,
        settings;

    beforeEach(function () {
        settings = Settings(context).getInstance();
        videoModelMock = new VideoModelMock();
        dashMetricsMock = new DashMetricsMock();
        streamMock = new StreamMock();
        streamControllerMock = new StreamControllerMock();
        uriFragmentModelMock = new URIFragmentModelMock();
        adapterMock = new AdapterMock();
        playbackController = PlaybackController(context).getInstance();
        serviceDescriptionController = ServiceDescriptionController(context).getInstance();

        playbackController.setConfig({
            videoModel: videoModelMock,
            dashMetrics: dashMetricsMock,
            streamController: streamControllerMock,
            uriFragmentModel: uriFragmentModelMock,
            adapter: adapterMock,
            serviceDescriptionController,
            settings: settings,
        });

        streamControllerMock.initialize([streamMock]);
    });

    afterEach(function () {
        playbackController.reset();
        playbackController = null;
    });

    describe('Not initialized', function () {
        it('should initialize', function () {

            expect(playbackController.getIsDynamic()).to.not.exist; // jshint ignore:line
            expect(playbackController.isPaused()).to.be.null; // jshint ignore:line
            expect(playbackController.isSeeking()).to.be.null; // jshint ignore:line
            expect(playbackController.getTime()).to.be.null; // jshint ignore:line
            expect(playbackController.getPlaybackRate()).to.be.null; // jshint ignore:line
            expect(playbackController.getPlayedRanges()).to.be.null; // jshint ignore:line
            expect(playbackController.getEnded()).to.be.null; // jshint ignore:line
            expect(playbackController.getCurrentLiveLatency()).to.be.NaN; // jshint ignore:line

            let streamInfo = {
                manifestInfo: {
                    isDynamic: true
                },
                start: 10
            };

            playbackController.initialize(streamInfo);
            streamMock.initialize(streamInfo);

            expect(playbackController.getIsDynamic()).to.equal(true);
        });
    });

    describe('Initialized', function () {

        beforeEach(function () {
            let streamInfo = {
                manifestInfo: {
                    isDynamic: true,
                    availableFrom: new Date()
                },
                start: 10,
                duration: 600
            };

            playbackController.initialize(streamInfo);
            streamMock.initialize(streamInfo);
        });

        it('should return NaN when getLiveDelay is called after a call to computeLiveDelay with no parameter', function () {
            expect(playbackController.computeAndSetLiveDelay.bind(playbackController)).not.to.throw();
            expect(playbackController.getLiveDelay()).to.be.NaN; // jshint ignore:line
        });

        describe('computeAndSetLiveDelay()', function () {
            let manifestInfo;

            beforeEach(function () {
                settings.reset();
                serviceDescriptionController.reset();
                manifestInfo = {}
            })

            it('should return NaN if no values specified', function () {
                const liveDelay = playbackController.computeAndSetLiveDelay(NaN, manifestInfo);

                expect(liveDelay).to.be.NaN;
            })

            it('should return live delay if specified in the settings', function () {
                settings.update({ streaming: { delay: { liveDelay: 20 } } });
                const liveDelay = playbackController.computeAndSetLiveDelay(NaN, manifestInfo);

                expect(liveDelay).to.equal(20);
            })

            it('should return live delay based on liveDelayFragmentCount if specified in the settings', function () {
                settings.update({ streaming: { delay: { liveDelayFragmentCount: 5 } } });
                const liveDelay = playbackController.computeAndSetLiveDelay(2, manifestInfo);

                expect(liveDelay).to.equal(10);
            })

            it('should return live delay based on Service Description', function () {
                let dummyManifestInfo = {
                    serviceDescriptions: [{
                        latency: {
                            target: 5000,
                            max: 8000,
                            min: 3000
                        }
                    }]
                }
                serviceDescriptionController.applyServiceDescription(dummyManifestInfo);
                const liveDelay = playbackController.computeAndSetLiveDelay(2, manifestInfo);

                expect(liveDelay).to.equal(5);
            })

            it('should return live delay based on suggestedPresentationDelay', function () {
                const adapterStub = sinon.stub(adapterMock, 'getSuggestedPresentationDelay').returns(12);
                const liveDelay = playbackController.computeAndSetLiveDelay(NaN, manifestInfo);

                expect(liveDelay).to.equal(12);
                adapterStub.restore();
            })

            it('should return live delay based on fragment duration and FRAGMENT_DURATION_FACTOR', function () {
                const liveDelay = playbackController.computeAndSetLiveDelay(2, manifestInfo);

                expect(liveDelay).to.equal(8);
            })

            it('should return live delay based on minBufferTime', function () {
                manifestInfo.minBufferTime = 8;
                const liveDelay = playbackController.computeAndSetLiveDelay(NaN, manifestInfo);

                expect(liveDelay).to.equal(32);
            })

            it('should prefer live delay based on liveDelay if both liveDelay and liveDelayFragmentCount are specified in the settings', function () {
                settings.update({ streaming: { delay: { liveDelayFragmentCount: 5, liveDelay: 40 } } });
                const liveDelay = playbackController.computeAndSetLiveDelay(2, manifestInfo);

                expect(liveDelay).to.equal(40);
            })

            it('should return live delay based on ServiceDescription if correct scheme id is specified', function () {
                manifestInfo.serviceDescriptions = [{
                    schemeIdUri: 'urn:dvb:dash:lowlatency:scope:2019',
                    latency: {
                        target: 13000
                    }
                }]

                serviceDescriptionController.applyServiceDescription(manifestInfo);
                const liveDelay = playbackController.computeAndSetLiveDelay(NaN, manifestInfo);

                expect(liveDelay).to.equal(13);
            })

            it('should ignore live delay based on ServiceDescription if wrong scheme id is specified', function () {
                manifestInfo.serviceDescriptions = [{
                    schemeIdUri: 'urn:dvb:dash:somescheme',
                    latency: {
                        target: 13000
                    }
                }]
                serviceDescriptionController.applyServiceDescription(manifestInfo);
                const liveDelay = playbackController.computeAndSetLiveDelay(NaN, manifestInfo);

                expect(liveDelay).to.be.NaN
            })

            it('should not apply live delay based on ServiceDescription if live delay is already defined', function () {
                settings.update({ streaming: { delay: { liveDelay: 20 } } });
                manifestInfo.serviceDescriptions = [{
                    schemeIdUri: 'urn:dvb:dash:lowlatency:scope:2019',
                    latency: {
                        target: 13000
                    }
                }]
                serviceDescriptionController.applyServiceDescription(manifestInfo);
                const liveDelay = playbackController.computeAndSetLiveDelay(NaN, manifestInfo);

                expect(liveDelay).to.equal(20);
            })

            it('should not apply live delay based on ServiceDescription if liveDelayFragmentCount is already defined', function () {
                settings.update({ streaming: { delay: { liveDelayFragmentCount: 5 } } });
                manifestInfo.serviceDescriptions = [{
                    schemeIdUri: 'urn:dvb:dash:lowlatency:scope:2019',
                    latency: {
                        target: 13000
                    }
                }]
                serviceDescriptionController.applyServiceDescription(manifestInfo);
                const liveDelay = playbackController.computeAndSetLiveDelay(2, manifestInfo);

                expect(liveDelay).to.equal(10);
            })
        })

        describe('video management', function () {

            it('should start playing video', function () {
                playbackController.play();
                expect(videoModelMock.isplaying).to.be.true; // jshint ignore:line
            });

            it('should pause the video', function () {
                playbackController.pause();
                expect(videoModelMock.ispaused).to.be.true; // jshint ignore:line
            });

            it('should return if video is paused', function () {

                expect(playbackController.isPaused()).to.be.false; // jshint ignore:line
                playbackController.pause();
                expect(playbackController.isPaused()).to.be.true; // jshint ignore:line
            });

            it('should seek the video', function () {
                playbackController.seek(10);
                expect(videoModelMock.time).to.equal(10);
            });

            it('should return if video is seeking', function () {
                videoModelMock.isseeking = true;
                expect(playbackController.isSeeking()).to.equal(videoModelMock.isseeking);
            });

            it('should return current video time', function () {
                videoModelMock.time = 2;
                expect(playbackController.getTime()).to.equal(videoModelMock.time);
            });

            it('should return video playback rate', function () {
                videoModelMock.playbackRate = 2;
                expect(playbackController.getPlaybackRate()).to.equal(videoModelMock.playbackRate);
            });

            it('should return video played range', function () {
                videoModelMock.playedRange = 3;
                expect(playbackController.getPlayedRanges()).to.equal(videoModelMock.playedRange);
            });

            it('should return video ended ', function () {
                videoModelMock.ended = true;
                expect(playbackController.getEnded()).to.equal(videoModelMock.ended);
            });
        });

        // A buffer controller may report the playhead's stall apart from the buffer state ABR reads
        // (a defended stream does: the stall from what is buffered ahead of the real playhead,
        // ABR's state from the level the scheduler reads).
        describe('the playhead stall', function () {
            let streamId;

            beforeEach(function () {
                videoModelMock.setStallState = sinon.spy();
                streamId = streamControllerMock.getActiveStreamInfo().id;
            });

            it('stalls the playhead on the playhead state, not the buffer state', function () {
                eventBus.trigger(Events.BUFFER_LEVEL_STATE_CHANGED, { state: MetricsConstants.BUFFER_LOADED, playheadState: MetricsConstants.BUFFER_EMPTY, isPlayheadStateChanged: true }, { streamId, mediaType: 'video' });
                expect(videoModelMock.setStallState.calledOnceWith('video', true)).to.be.true;
                expect(playbackController.getPlaybackStalled()).to.be.true;
            });

            it('leaves the stall alone when only the buffer state changed', function () {
                eventBus.trigger(Events.BUFFER_LEVEL_STATE_CHANGED, { state: MetricsConstants.BUFFER_EMPTY, playheadState: MetricsConstants.BUFFER_LOADED, isPlayheadStateChanged: false }, { streamId, mediaType: 'video' });
                expect(videoModelMock.setStallState.called).to.be.false;
                expect(playbackController.getPlaybackStalled()).to.be.false;
            });

            it('follows the buffer state where no playhead state is given', function () {
                eventBus.trigger(Events.BUFFER_LEVEL_STATE_CHANGED, { state: MetricsConstants.BUFFER_EMPTY }, { streamId, mediaType: 'video' });
                expect(videoModelMock.setStallState.calledOnceWith('video', true)).to.be.true;
            });
        });

        // Dodge: when the trailing phase begins and where a stream's end checks stand depend on the time since the
        // end of the stream, which a stall after the end does not count.
        describe('the time since the stream ended', function () {
            let clock, streamId;

            beforeEach(function () {
                clock = sinon.useFakeTimers({ now: 1700000000000, toFake: ['Date'] });
                videoModelMock.setStallState = sinon.spy();
                streamId = streamControllerMock.getActiveStreamInfo().id;
            });

            afterEach(function () {
                clock.restore();
            });

            function bufferState(state) {
                eventBus.trigger(Events.BUFFER_LEVEL_STATE_CHANGED, { state, playheadState: state, isPlayheadStateChanged: true },
                    { streamId, mediaType: 'video' });
            }

            it('is 0 before the stream has ended, and counts from the element\'s ended', function () {
                expect(playbackController.getTimeSinceStreamEnd()).to.equal(0);
                videoModelMock.fireEvent('ended');
                clock.tick(2000);
                expect(playbackController.getTimeSinceStreamEnd()).to.equal(2);
            });

            it('leaves out a stall that begins and ends after the end', function () {
                videoModelMock.fireEvent('ended');
                clock.tick(1000);
                bufferState(MetricsConstants.BUFFER_EMPTY);
                clock.tick(3000);
                bufferState(MetricsConstants.BUFFER_LOADED);
                clock.tick(1000);
                expect(playbackController.getTimeSinceStreamEnd()).to.equal(2);
            });
        });

        describe('video event handler', function () {
            it('should handle canplay event', function (done) {
                let onCanPlay = function () {
                    eventBus.off(Events.CAN_PLAY, onCanPlay);
                    done();
                };

                eventBus.on(Events.CAN_PLAY, onCanPlay, this);
                videoModelMock.fireEvent('canplay');

            });

            it('should handle play event', function (done) {
                videoModelMock.time = 10;
                let onPlay = function (e) {
                    eventBus.off(Events.PLAYBACK_STARTED, onPlay);

                    expect(e.startTime).to.equal(10);
                    done();
                };

                eventBus.on(Events.PLAYBACK_STARTED, onPlay, this);
                videoModelMock.fireEvent('play');
            });

            it('should handle playing event', function (done) {
                videoModelMock.time = 10;
                let onPlaying = function (e) {
                    eventBus.off(Events.PLAYBACK_PLAYING, onPlaying);

                    expect(e.playingTime).to.equal(10);
                    done();
                };

                eventBus.on(Events.PLAYBACK_PLAYING, onPlaying, this);
                videoModelMock.fireEvent('playing');
            });

            it('should handle pause event', function (done) {
                let onPaused = function () {
                    eventBus.off(Events.PLAYBACK_PAUSED, onPaused);
                    done();
                };

                eventBus.on(Events.PLAYBACK_PAUSED, onPaused, this);
                videoModelMock.fireEvent('pause');
            });

            it('should handle seeking event', function (done) {
                videoModelMock.time = 10;
                let onSeeking = function (e) {
                    eventBus.off(Events.PLAYBACK_SEEKING, onSeeking);

                    expect(e.seekTime).to.equal(10);
                    done();
                };

                eventBus.on(Events.PLAYBACK_SEEKING, onSeeking, this);
                videoModelMock.fireEvent('seeking');
            });

            it('should handle seeked event', function (done) {
                let onSeeked = function () {
                    eventBus.off(Events.PLAYBACK_SEEKED, onSeeked);
                    done();
                };

                eventBus.on(Events.PLAYBACK_SEEKED, onSeeked, this);
                videoModelMock.fireEvent('seeked');
            });

            it('should handle progress event', function (done) {
                let onProgress = function () {
                    eventBus.off(Events.PLAYBACK_PROGRESS, onProgress);
                    done();
                };

                eventBus.on(Events.PLAYBACK_PROGRESS, onProgress, this);
                videoModelMock.fireEvent('progress');
            });

            it('should handle ratechange event', function (done) {
                videoModelMock.playbackRate = 2;
                let onEvent = function (e) {
                    eventBus.off(Events.PLAYBACK_RATE_CHANGED, onEvent);

                    expect(e.playbackRate).to.equal(videoModelMock.playbackRate);
                    done();
                };

                eventBus.on(Events.PLAYBACK_RATE_CHANGED, onEvent, this);
                videoModelMock.fireEvent('ratechange');
            });

            it('should handle loadedmetadata event', function (done) {
                let onPlaybackMetaDataLoaded = function () {
                    eventBus.off(Events.PLAYBACK_METADATA_LOADED, onPlaybackMetaDataLoaded);
                    done();
                };

                eventBus.on(Events.PLAYBACK_METADATA_LOADED, onPlaybackMetaDataLoaded, this);
                videoModelMock.fireEvent('loadedmetadata');
            });

            it('should handle ended event', function (done) {
                let onEnded = function () {
                    eventBus.off(Events.PLAYBACK_ENDED, onEnded);
                    done();
                };

                eventBus.on(Events.PLAYBACK_ENDED, onEnded, this);
                videoModelMock.fireEvent('ended');
            });

            it('should handle error event', function (done) {
                let onError = function (e) {
                    eventBus.off(Events.PLAYBACK_ERROR, onError);

                    expect(e.error.message).to.equal('error');
                    done();
                };

                eventBus.on(Events.PLAYBACK_ERROR, onError, this);
                videoModelMock.fireEvent('error', [{ target: { error: { code: 3, message: 'error' } } }]);
            });

            it('should handle stalled event', function (done) {
                let onStalled = function () {
                    eventBus.off(Events.PLAYBACK_STALLED, onStalled);
                    done();
                };

                eventBus.on(Events.PLAYBACK_STALLED, onStalled, this);
                videoModelMock.fireEvent('stalled');
            });

            it('should handle timeupdate event', function (done) {
                let onTimeUpdated = function () {
                    eventBus.off(Events.PLAYBACK_TIME_UPDATED, onTimeUpdated);
                    done();
                };

                eventBus.on(Events.PLAYBACK_TIME_UPDATED, onTimeUpdated, this);
                videoModelMock.fireEvent('timeupdate');
            });

            it('should handle waiting event', function (done) {
                let onPlaybackWaiting = function () {
                    eventBus.off(Events.PLAYBACK_WAITING, onPlaybackWaiting);
                    done();
                };

                eventBus.on(Events.PLAYBACK_WAITING, onPlaybackWaiting, this);
                videoModelMock.fireEvent('waiting');
            });
        });
    });
});
