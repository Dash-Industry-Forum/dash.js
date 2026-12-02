import { describe, it, beforeEach, afterEach, expect, vi } from 'vite-plus/test';
import TextController from '../../../../src/streaming/text/TextController.js';
import VoHelper from '../../helpers/VOHelper.js';
import Constants from '../../../../src/streaming/constants/Constants.js';
import VideoModelMock from '../../mocks/VideoModelMock.js';
import MediaControllerMock from '../../mocks/MediaControllerMock.js';
import BaseURLControllerMock from '../../mocks/BaseURLControllerMock.js';
import AdapterMock from '../../mocks/AdapterMock.js';
import Settings from '../../../../src/core/Settings.js';
import FactoryMaker from '../../../../src/core/FactoryMaker.js';

describe('TextController', () => {
    let context;
    let settings;
    let streamInfo;
    let videoModelMock;
    let mediaControllerMock;
    let textController;

    function createUnderTest(overrides = {}) {
        const controller = TextController(context).create({
            videoModel: videoModelMock,
            mediaController: mediaControllerMock,
            baseURLController: new BaseURLControllerMock(),
            adapter: new AdapterMock(),
            streamInfo,
            settings,
            ...overrides
        });
        controller.initialize();
        controller.initializeForStream(streamInfo);
        return controller;
    }

    // Controller with two fragmented STPP tracks and the text tracks created
    function createWithFragmentedTracks() {
        const mediaInfo = {
            lang: 'ger',
            label: 'ger',
            labels: '',
            roles: ['main'],
            id: 'track1',
            mimeType: 'codecs="stpp',
            isFragmented: true,
            isEmbedded: false
        };
        const mediaInfo2 = {
            lang: 'eng',
            label: 'eng',
            labels: '',
            roles: ['alternate'],
            id: 'track2',
            mimeType: 'codecs="stpp',
            isFragmented: true,
            isEmbedded: false
        };
        const controller = createUnderTest();
        controller.addMediaInfosToBuffer(streamInfo, Constants.TEXT, [mediaInfo, mediaInfo2], null);
        controller.createTracks(streamInfo);
        return controller;
    }

    beforeEach(() => {
        context = {};
        settings = Settings(context).getInstance();
        streamInfo = new VoHelper().getDummyStreamInfo();
        videoModelMock = new VideoModelMock();
        mediaControllerMock = new MediaControllerMock();
    });

    afterEach(() => {
        textController.reset();
    });

    describe('enableText', () => {
        beforeEach(() => {
            textController = createWithFragmentedTracks();
        });

        [-1, undefined, 'toto'].forEach((enable) => {
            it(`throws and keeps the text state when enable is ${enable}`, () => {
                const textEnabled = textController.isTextEnabled();

                const enableText = () => textController.enableText(streamInfo.id, enable);

                expect(enableText).toThrow(Constants.BAD_ARGUMENT_ERROR);
                expect(textController.isTextEnabled()).toBe(textEnabled);
            });
        });

        it('keeps the text state when it is set to its current value', () => {
            const textEnabled = textController.isTextEnabled();

            textController.enableText(streamInfo.id, textEnabled);

            expect(textController.isTextEnabled()).toBe(textEnabled);
        });
    });

    describe('setTextTrack', () => {
        describe('with fragmented tracks', () => {
            beforeEach(() => {
                textController = createWithFragmentedTracks();
            });

            it('disables all tracks when the index is -1', () => {
                videoModelMock.tracks = [{
                    id: 'track1'
                }, {
                    id: 'track2'
                }];
                textController.setTextTrack(streamInfo.id, 0);

                textController.setTextTrack(streamInfo.id, -1);

                expect(textController.getAllTracksAreDisabled()).toBe(true);
            });

            it('enables the tracks when a track index is given', () => {
                videoModelMock.tracks = [{
                    id: 'track1',
                    mode: 'showing'
                }, {
                    id: 'track2'
                }];

                textController.setTextTrack(streamInfo.id, 0);

                expect(textController.getAllTracksAreDisabled()).toBe(false);
            });
        });

        describe('switching to a fragmented track', () => {
            const fragmentedTrack = { lang: 'ger', id: 'track1', isFragmented: true, isEmbedded: false };
            const otherFragmentedTrack = { lang: 'eng', id: 'track2', isFragmented: true, isEmbedded: false };
            const embeddedTrack = { lang: 'eng', id: 'CC1', isFragmented: true, isEmbedded: true };
            const sideloadedTrack = { lang: 'fre', id: 'side', isFragmented: false, isEmbedded: false };
            let deleteCuesFromTrackIdx;

            // Shows oldTrack (text track index 0) while otherFragmentedTrack is loaded; fragmentedTrack has index 1
            function createWithShownTrack(oldTrack) {
                const textTrackInfos = [oldTrack, fragmentedTrack];
                let currentTrackIdx = 0;
                FactoryMaker.extend('TextTracks', () => ({
                    initialize: vi.fn(),
                    addTextTrackInfo: vi.fn(),
                    createTracks: vi.fn(),
                    deleteAllTextTracks: vi.fn(),
                    disableManualTracks: vi.fn(),
                    invalidateCueWindow: vi.fn(),
                    setModeForTrackIdx: vi.fn(),
                    getTextTrackInfos: () => textTrackInfos,
                    getCurrentTrackIdx: () => currentTrackIdx,
                    setCurrentTrackIdx: (idx) => {
                        currentTrackIdx = idx;
                    },
                    getCurrentTextTrackInfo: () => textTrackInfos[currentTrackIdx],
                    deleteCuesFromTrackIdx
                }), false, context);
                mediaControllerMock.tracks = [fragmentedTrack, otherFragmentedTrack];
                // The fragmented track loaded before the switch
                mediaControllerMock.track = otherFragmentedTrack;

                const controller = createUnderTest();
                controller.addMediaInfosToBuffer(streamInfo, Constants.TEXT, [fragmentedTrack, otherFragmentedTrack]);
                return controller;
            }

            beforeEach(() => {
                deleteCuesFromTrackIdx = vi.fn();
            });

            it('deletes the cues of the previous fragmented track', () => {
                textController = createWithShownTrack(otherFragmentedTrack);

                textController.setTextTrack(streamInfo.id, 1);

                expect(deleteCuesFromTrackIdx.mock.calls).toEqual([[0]]);
            });

            it('deletes the cues of the previous fragmented track when text was disabled in between', () => {
                textController = createWithShownTrack(otherFragmentedTrack);

                textController.setTextTrack(streamInfo.id, -1);
                textController.setTextTrack(streamInfo.id, 1);

                expect(deleteCuesFromTrackIdx.mock.calls).toEqual([[0]]);
            });

            [
                { kind: 'embedded', oldTrack: embeddedTrack },
                { kind: 'non-fragmented', oldTrack: sideloadedTrack }
            ].forEach(({ kind, oldTrack }) => {
                it(`keeps the cues of a previous ${kind} track`, () => {
                    textController = createWithShownTrack(oldTrack);

                    textController.setTextTrack(streamInfo.id, 1);

                    expect(deleteCuesFromTrackIdx).not.toHaveBeenCalled();
                });
            });
        });
    });
});
