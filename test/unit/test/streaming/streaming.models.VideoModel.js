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

        // Dodge: a rate waiting for the element to load enough data is replaced by a newer one, as it would be once both
        // had run, so the element's next canplay cannot bring the older rate back.
        it('Dodge: a rate set once the element can play replaces one still waiting for it', () => {
            videoElementMock.playbackRate = 1;
            videoElementMock.readyState = Constants.VIDEO_ELEMENT_READY_STATES.HAVE_CURRENT_DATA;
            videoModel.setPlaybackRate(0.5);
            videoElementMock.readyState = Constants.VIDEO_ELEMENT_READY_STATES.HAVE_FUTURE_DATA;
            videoModel.setPlaybackRate(2);

            const canplay = document.createEvent('Event');
            canplay.initEvent('canplay', true, false);
            videoElementMock.dispatchEvent(canplay);
            expect(videoElementMock.playbackRate).to.equal(2);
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

            // A stall's end waits for the element's ready state to set the rate back. A stall that begins meanwhile, in
            // another media type, found the element's rate at the first stall's 0 and saved it, and the rate set back
            // at its end was 1, not the rate the application had set; and the first stall's end, still waiting,
            // set a rate when the element could play, ending the second stall early. Dodge turns synthetic stall
            // events on for defended playback (PLAY-3), where the members of a set stall at moments of their own, and
            // the playhead clock plays at the element's rate. While a defense is active, a stall that begins while the
            // end of the one before waits continues that one, and a stall's end keeps a rate the application set
            // during it; without one, dash.js's behavior stands.
            describe('Dodge: the playback rate across stalls while a defense is active', () => {
                const canplay = () => {
                    const event = document.createEvent('Event');
                    event.initEvent('canplay', true, false);
                    return event;
                };

                beforeEach(() => {
                    context._dodgeHandler = { isDodgeActive: () => true };
                });

                afterEach(() => {
                    delete context._dodgeHandler;
                });

                it('a stall that begins while the one before waits to end keeps the rate the application set', () => {
                    videoElementMock.playbackRate = 0.5;
                    videoElementMock.readyState = Constants.VIDEO_ELEMENT_READY_STATES.HAVE_FUTURE_DATA;
                    videoModel.setStallState('video', true);
                    videoElementMock.readyState = Constants.VIDEO_ELEMENT_READY_STATES.HAVE_CURRENT_DATA;
                    videoModel.setStallState('video', false);
                    videoElementMock.readyState = Constants.VIDEO_ELEMENT_READY_STATES.HAVE_FUTURE_DATA;
                    videoModel.setStallState('audio', true);
                    expect(videoElementMock.playbackRate).to.equal(0);

                    videoModel.setStallState('audio', false);
                    expect(videoElementMock.playbackRate).to.equal(0.5);
                });

                it('the end of a stall still waiting for the ready state does not end a stall that began since', () => {
                    videoElementMock.playbackRate = 1;
                    videoElementMock.readyState = Constants.VIDEO_ELEMENT_READY_STATES.HAVE_FUTURE_DATA;
                    videoModel.setStallState('video', true);
                    videoElementMock.readyState = Constants.VIDEO_ELEMENT_READY_STATES.HAVE_CURRENT_DATA;
                    videoModel.setStallState('video', false);
                    videoElementMock.readyState = Constants.VIDEO_ELEMENT_READY_STATES.HAVE_FUTURE_DATA;
                    videoModel.setStallState('audio', true);
                    videoElementMock.dispatchEvent(canplay());
                    expect(videoElementMock.playbackRate).to.equal(0);
                });

                // A stall that begins while the element still cannot play halts nothing itself, since the element is
                // not playing; the end that waits would have let it play with the new stall's media type still out.
                it('the end of a stall still waiting does not end a stall that began before the element could play', () => {
                    videoElementMock.playbackRate = 1;
                    videoElementMock.readyState = Constants.VIDEO_ELEMENT_READY_STATES.HAVE_FUTURE_DATA;
                    videoModel.setStallState('video', true);
                    videoElementMock.readyState = Constants.VIDEO_ELEMENT_READY_STATES.HAVE_CURRENT_DATA;
                    videoModel.setStallState('video', false);
                    videoModel.setStallState('audio', true);
                    videoElementMock.readyState = Constants.VIDEO_ELEMENT_READY_STATES.HAVE_FUTURE_DATA;
                    videoElementMock.dispatchEvent(canplay());
                    expect(videoElementMock.playbackRate).to.equal(0);
                });

                it('a stall after one whose end waited for the ready state saves the rate the application set since', () => {
                    videoElementMock.playbackRate = 1;
                    videoElementMock.readyState = Constants.VIDEO_ELEMENT_READY_STATES.HAVE_FUTURE_DATA;
                    videoModel.setStallState('video', true);
                    videoElementMock.readyState = Constants.VIDEO_ELEMENT_READY_STATES.HAVE_CURRENT_DATA;
                    videoModel.setStallState('video', false);
                    videoElementMock.readyState = Constants.VIDEO_ELEMENT_READY_STATES.HAVE_FUTURE_DATA;
                    videoElementMock.dispatchEvent(canplay());
                    videoElementMock.playbackRate = 0.5;

                    videoModel.setStallState('video', true);
                    videoModel.setStallState('video', false);
                    expect(videoElementMock.playbackRate).to.equal(0.5);
                });

                // MediaPlayer.setPlaybackRate sets the element's rate, during a stall too; the stall's end set back the
                // rate from before the stall, in place of the one the application had set since.
                it('the end of a stall keeps a rate the application set during it', () => {
                    videoElementMock.playbackRate = 1;
                    videoElementMock.readyState = Constants.VIDEO_ELEMENT_READY_STATES.HAVE_FUTURE_DATA;
                    videoModel.setStallState('video', true);
                    videoElementMock.playbackRate = 0.5;
                    videoModel.setStallState('video', false);
                    expect(videoElementMock.playbackRate).to.equal(0.5);
                });
            });

            it('without a defense, the end of a stall sets back the rate saved when it began, as dash.js does', () => {
                videoElementMock.playbackRate = 1;
                videoElementMock.readyState = Constants.VIDEO_ELEMENT_READY_STATES.HAVE_FUTURE_DATA;
                videoModel.setStallState('video', true);
                videoElementMock.playbackRate = 0.5;
                videoModel.setStallState('video', false);
                expect(videoElementMock.playbackRate).to.equal(1);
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