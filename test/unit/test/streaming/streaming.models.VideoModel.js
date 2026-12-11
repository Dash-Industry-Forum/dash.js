import VideoModel from '../../../../src/streaming/models/VideoModel.js';
import VideoElementMock from '../../mocks/VideoElementMock.js';
import Settings from '../../../../src/core/Settings.js';
import Constants from '../../../../src/streaming/constants/Constants.js';

import {expect} from 'chai';

describe('VideoModel', () => {
    const context = {};
    const videoModel = VideoModel(context).getInstance();
    const videoElementMock = new VideoElementMock();
    const settings = Settings(context).getInstance();

    beforeEach(() => {
        videoModel.setElement(videoElementMock);
    });

    afterEach(() => {
        videoModel.reset();
        videoElementMock.reset();
        settings.reset();
    });

    describe('setPlaybackRate()', () => {
        it('Should always set playback rate even when not in ready state if ignoring ready state', () => {
            videoElementMock.playbackRate = 1;
            videoElementMock.readyState = Constants.VIDEO_ELEMENT_READY_STATES.HAVE_NOTHING;

            videoModel.setPlaybackRate(0, true);
            expect(videoElementMock.playbackRate).to.equal(0);
        });

        it('Should set playback rate if the video element is in ready state', () => {
            videoElementMock.playbackRate = 1;
            videoElementMock.readyState = Constants.VIDEO_ELEMENT_READY_STATES.HAVE_FUTURE_DATA;
            
            videoModel.setPlaybackRate(0.5, false);
            expect(videoElementMock.playbackRate).to.equal(0.5);
        });
    });

    describe('setStallState()', () => {        
        describe('syntheticStallEvents enabled', () => {            
            beforeEach(() => {
                settings.update({ streaming: { buffer: { syntheticStallEvents: { enabled: true, ignoreReadyState: false } }}});
                videoModel.setConfig({ settings });
            })

            it('Should set playback rate to 0 on stall if video element is in ready state', () => {
                videoElementMock.playbackRate = 1;
                videoElementMock.readyState = Constants.VIDEO_ELEMENT_READY_STATES.HAVE_FUTURE_DATA;

                videoModel.setStallState('video', true);

                expect(videoElementMock.playbackRate).to.equal(0);
            });

            it('Should emit a waiting event on stall if video element is in ready state', (done) => {
                videoElementMock.readyState = Constants.VIDEO_ELEMENT_READY_STATES.HAVE_FUTURE_DATA;

                const onWaiting = () => {
                    videoElementMock.removeEventListener('waiting', onWaiting);
                    done();
                };
                videoElementMock.addEventListener('waiting', onWaiting);

                videoModel.setStallState('video', true);
            });

            it('Should emit a playing event on stall end even if not in ready state if ignoring ready state', (done) => {
                settings.update({ streaming: { buffer: { syntheticStallEvents: { enabled: true, ignoreReadyState: true } }}});
                
                videoElementMock.readyState = Constants.VIDEO_ELEMENT_READY_STATES.HAVE_NOTHING;

                const onPlaying = () => {
                    videoElementMock.removeEventListener('playing', onPlaying);
                    done();
                }
                videoElementMock.addEventListener('playing', onPlaying);

                videoModel.setStallState('video', false);
            });

            it('Should emit a playing event on stall end if video element is in ready state', (done) => {
                videoElementMock.readyState = Constants.VIDEO_ELEMENT_READY_STATES.HAVE_FUTURE_DATA;

                const onPlaying = () => {
                    videoElementMock.removeEventListener('playing', onPlaying);
                    done();
                }
                videoElementMock.addEventListener('playing', onPlaying);

                videoModel.setStallState('video', false);
            });

            // Dodge turns synthetic stall events on for defended playback (PLAY-3). A stall's end waits for the
            // element's ready state; a player destroyed meanwhile detaches the element, whose event can still come.
            it('Dodge: a stall end still waiting for the ready state does nothing once the element is detached', () => {
                videoElementMock.playbackRate = 1;
                videoElementMock.readyState = Constants.VIDEO_ELEMENT_READY_STATES.HAVE_FUTURE_DATA;
                videoModel.setStallState('video', true);
                videoElementMock.readyState = Constants.VIDEO_ELEMENT_READY_STATES.HAVE_CURRENT_DATA;
                videoModel.setStallState('video', false);

                videoModel.setElement(null);
                videoElementMock.readyState = Constants.VIDEO_ELEMENT_READY_STATES.HAVE_FUTURE_DATA;
                const canplay = document.createEvent('Event');
                canplay.initEvent('canplay', true, false);

                expect(() => videoElementMock.dispatchEvent(canplay)).not.to.throw();
                expect(videoElementMock.playbackRate).to.equal(0);
            });

            // The stall's end sets the rate back once the element can play, and setPlaybackRate itself waits for
            // that again if the element has fallen back by then, as Firefox's has at the end of the media. That wait
            // was left on the element; a page that plays its next video in it had the old player's handler fire there,
            // and throw, since the old player had let the element go.
            it('Dodge: a playback rate still waiting for the ready state does nothing once the element is detached', () => {
                const canplay = () => {
                    const event = document.createEvent('Event');
                    event.initEvent('canplay', true, false);
                    return event;
                };
                videoElementMock.playbackRate = 1;
                videoElementMock.readyState = Constants.VIDEO_ELEMENT_READY_STATES.HAVE_FUTURE_DATA;
                videoModel.setStallState('video', true);
                videoElementMock.readyState = Constants.VIDEO_ELEMENT_READY_STATES.HAVE_CURRENT_DATA;
                videoModel.setStallState('video', false);
                videoElementMock.dispatchEvent(canplay());

                videoModel.setElement(null);
                videoElementMock.readyState = Constants.VIDEO_ELEMENT_READY_STATES.HAVE_FUTURE_DATA;

                expect(() => videoElementMock.dispatchEvent(canplay())).not.to.throw();
                expect(videoElementMock.playbackRate).to.equal(0);
            });
        });
    });
});