import { describe, it, beforeEach, afterEach, expect, vi } from 'vite-plus/test';
import MediaController from '../../../../src/streaming/controllers/MediaController.js';
import EventBus from '../../../../src/core/EventBus.js';
import Constants from '../../../../src/streaming/constants/Constants.js';
import Events from '../../../../src/core/events/Events.js';
import Settings from '../../../../src/core/Settings.js';
import CustomParametersModel from '../../../../src/streaming/models/CustomParametersModel.js';
import SegmentSequenceProperties from '../../../../src/dash/vo/SegmentSequenceProperties.js';
import DomStorageMock from '../../mocks/DomStorageMock.js';

describe('MediaController', () => {
    const trackType = Constants.AUDIO;
    const streamInfo = { id: 'id' };
    const ROLE_MAIN = { schemeIdUri: 'urn:mpeg:dash:role:2011', value: 'main' };
    const ROLE_DUB = { schemeIdUri: 'urn:mpeg:dash:role:2011', value: 'dub' };
    const STEREO = { schemeIdUri: 'urn:mpeg:mpegB:cicp:ChannelConfiguration', value: '2' };

    let context;
    let settings;
    let customParametersModel;
    let mediaController;

    let domStorage;

    function createUnderTest() {
        const controller = MediaController(context).getInstance();
        controller.setConfig({
            domStorage,
            settings,
            customParametersModel,
            mediaPlayerModel: { getAbrBitrateParameter: () => -1 }
        });
        return controller;
    }

    function createTrack(overrides = {}) {
        return {
            type: trackType,
            streamInfo,
            lang: 'fr',
            viewpoint: null,
            roles: [ROLE_MAIN],
            accessibility: [],
            audioChannelConfiguration: [STEREO],
            ...overrides
        };
    }

    beforeEach(() => {
        context = {};
        settings = Settings(context).getInstance();
        customParametersModel = CustomParametersModel(context).getInstance();
        domStorage = new DomStorageMock();
        mediaController = createUnderTest();
    });

    afterEach(() => {
        mediaController.reset();
    });

    describe('initial settings', () => {
        it('ignores a value without type', () => {
            mediaController.setInitialSettings(undefined, 'testvalue');

            expect(mediaController.getInitialSettings(undefined)).toBeNull();
            expect(mediaController.getInitialSettings('undefined')).toBeUndefined();
        });

        it('keeps the previous value when the value is undefined', () => {
            mediaController.setInitialSettings('test', 'testvalue');

            mediaController.setInitialSettings('test');

            expect(mediaController.getInitialSettings('test')).toBe('testvalue');
        });

        it('returns the value set for the type', () => {
            expect(mediaController.getInitialSettings('test')).toBeUndefined();

            mediaController.setInitialSettings('test', 'testvalue');

            expect(mediaController.getInitialSettings('test')).toBe('testvalue');
        });
    });

    describe('matchSettingsLang', () => {
        it('matches a language range only in the direction of the preference', () => {
            expect(mediaController.matchSettingsLang({ lang: 'en-GB' }, { lang: 'en' })).toBe(false);
            expect(mediaController.matchSettingsLang({ lang: 'en-US' }, { lang: 'en-GB' })).toBe(false);
            expect(mediaController.matchSettingsLang({ lang: 'en-GB' }, { lang: 'en-GB' })).toBe(true);
        });
    });

    describe('areTracksEqual', () => {
        const track = {
            id: 'id',
            viewpoint: null,
            lang: 'lang',
            roles: [ROLE_MAIN],
            accessibility: [{ schemeIdUri: 'urn:mpeg:dash:role:2011', value: 'description' }],
            audioChannelConfiguration: [STEREO]
        };
        const trackWithDescriptors = {
            ...track,
            viewpoint: [{ schemeIdUri: 'test:scheme:2023', value: 'vp1' }],
            accessibility: { schemeIdUri: 'urn:scheme:test:2023', value: 'description' }
        };

        [
            { name: 'the ids differ', track1: track, track2: { ...track, id: 'id2' } },
            {
                name: 'the accessibility descriptors differ in schemeIdUri',
                track1: { ...track, accessibility: { schemeIdUri: 'urn:scheme:test:1:2023', value: 'description' } },
                track2: { ...track, accessibility: { schemeIdUri: 'urn:scheme:test:2:2023', value: 'description' } }
            },
            {
                name: 'the viewpoints differ in value',
                track1: trackWithDescriptors,
                track2: { ...trackWithDescriptors, viewpoint: [{ schemeIdUri: 'test:scheme:2023', value: 'vp2' }] }
            },
            {
                name: 'the supplemental properties differ',
                track1: { id: 'id', supplementalProperties: [{ schemeIdUri: 'urn:test:scheme:ABC', value: 'ABC' }] },
                track2: {
                    id: 'id',
                    supplementalProperties: [
                        { schemeIdUri: 'urn:test:scheme:ABC', value: 'ABC' },
                        { schemeIdUri: 'urn:test:scheme:1', value: '2' }
                    ]
                }
            },
            { name: 'the first track is null', track1: null, track2: track },
            { name: 'the second track is null', track1: track, track2: null }
        ].forEach(({ name, track1, track2 }) => {
            it(`returns false when ${name}`, () => {
                expect(mediaController.areTracksEqual(track1, track2)).toBe(false);
            });
        });

        const supplementalProperties = [
            { schemeIdUri: 'urn:test:scheme:1', value: '2' },
            { schemeIdUri: 'urn:test:scheme:2', value: 'ABC' }
        ];

        [
            { name: 'all properties are equal', track1: trackWithDescriptors, track2: { ...trackWithDescriptors } },
            {
                name: 'the supplemental properties are equal',
                track1: { id: 'id', supplementalProperties },
                track2: { id: 'id', supplementalProperties: supplementalProperties.map((p) => ({ ...p })) }
            },
            { name: 'both tracks are null', track1: null, track2: null }
        ].forEach(({ name, track1, track2 }) => {
            it(`returns true when ${name}`, () => {
                expect(mediaController.areTracksEqual(track1, track2)).toBe(true);
            });
        });
    });

    describe('track management', () => {
        it('getTracksFor returns an empty array without parameters', () => {
            expect(mediaController.getTracksFor()).toEqual([]);
        });

        it('getTracksFor returns an empty array when no track was added for the stream', () => {
            expect(mediaController.getTracksFor(Constants.VIDEO, streamInfo.id)).toEqual([]);
        });

        it('getCurrentTrackFor returns null without parameters', () => {
            expect(mediaController.getCurrentTrackFor()).toBeNull();
        });

        it('getTracksFor returns the added track', () => {
            const track = createTrack();

            mediaController.addTrack(track);

            expect(mediaController.getTracksFor(trackType, streamInfo.id)).toEqual([track]);
        });

        it('setTrack ignores a track without streamInfo', () => {
            const track = createTrack();
            const onTrackChanged = vi.fn();
            mediaController.addTrack(track);
            mediaController.setTrack(track);
            EventBus(context).getInstance().on(Events.CURRENT_TRACK_CHANGED, onTrackChanged);

            mediaController.setTrack({ type: trackType });

            expect(mediaController.getCurrentTrackFor(trackType, streamInfo.id)).toBe(track);
            expect(onTrackChanged).not.toHaveBeenCalled();
        });

        it('setTrack makes an added track the current track', () => {
            const track = createTrack();
            mediaController.addTrack(track);

            mediaController.setTrack(track);

            expect(mediaController.getCurrentTrackFor(trackType, streamInfo.id)).toBe(track);
        });

        it('isCurrentTrack returns true for the current track', () => {
            const track = createTrack({ accessibility: [{ schemeIdUri: 'urn:mpeg:dash:role:2011', value: 'description' }] });
            mediaController.addTrack(track);

            mediaController.setTrack(track);

            expect(mediaController.isCurrentTrack(track)).toBe(true);
        });

        it('isCurrentTrack returns false for a null track', () => {
            const track = createTrack();
            mediaController.addTrack(track);

            mediaController.setTrack(track);

            expect(mediaController.isCurrentTrack(null)).toBe(false);
        });

        it('setTrack dispatches CURRENT_TRACK_CHANGED with the old and new track when the track changes', () => {
            const track1 = createTrack({ lang: 'fr', isFragmented: true });
            const track2 = createTrack({ lang: 'en', isFragmented: true });
            const onTrackChanged = vi.fn();
            mediaController.addTrack(track1);
            mediaController.addTrack(track2);
            mediaController.setTrack(track1);
            EventBus(context).getInstance().on(Events.CURRENT_TRACK_CHANGED, onTrackChanged);

            mediaController.setTrack(track2);

            expect(onTrackChanged).toHaveBeenCalledOnce();
            expect(onTrackChanged).toHaveBeenCalledWith(expect.objectContaining({
                oldMediaInfo: track1,
                newMediaInfo: track2,
                switchMode: Constants.TRACK_SWITCH_MODE_ALWAYS_REPLACE
            }));
        });
    });

    describe('saving the settings of the selected track', () => {
        const noLanguage = { lang: undefined, roles: [], audioChannelConfiguration: [] };
        const VIEWPOINT = { schemeIdUri: 'test:scheme:2023', value: 'vp1' };

        it.each([
            ['a viewpoint', { viewpoint: [VIEWPOINT] }, { viewpoint: VIEWPOINT }],
            ['an accessibility descriptor', { accessibility: [ROLE_DUB] }, { accessibility: ROLE_DUB }],
            ['an audio channel configuration', { audioChannelConfiguration: [STEREO] }, { audioChannelConfiguration: STEREO }]
        ])('saves the settings of a track without language that has %s', (_, properties, expected) => {
            const track = createTrack({ ...noLanguage, ...properties });
            mediaController.addTrack(track);

            mediaController.setTrack(track);

            expect(domStorage.getSavedMediaSettings(trackType)).toEqual(expect.objectContaining(expected));
        });

        it('saves no settings for a track without language, viewpoint, accessibility or audio channel configuration', () => {
            const track = createTrack(noLanguage);
            mediaController.addTrack(track);

            mediaController.setTrack(track);

            expect(domStorage.getSavedMediaSettings(trackType)).toBeNull();
        });
    });

    describe('setInitialMediaSettingsForType', () => {
        const frTrack = {
            id: 0,
            type: trackType,
            streamInfo,
            lang: 'fr',
            viewpoint: [{ schemeIdUri: 'test:scheme:2023', value: 'vp1' }],
            roles: [ROLE_MAIN],
            accessibility: 1,
            audioChannelConfiguration: [STEREO]
        };
        const qtzTrack = {
            id: 'qtz',
            type: trackType,
            streamInfo,
            lang: 'qtz',
            viewpoint: [{ schemeIdUri: 'test:scheme:2023', value: 'vp2' }],
            roles: [ROLE_MAIN],
            accessibility: 1,
            audioChannelConfiguration: [STEREO]
        };
        const enTrack = {
            id: 2,
            type: trackType,
            streamInfo,
            lang: 'en',
            viewpoint: null,
            roles: [ROLE_MAIN],
            accessibility: [],
            audioChannelConfiguration: [{ schemeIdUri: 'urn:mpeg:mpegB:cicp:ChannelConfiguration', value: '6' }],
            selectionPriority: 5
        };
        const enADTrack = {
            id: 3,
            type: trackType,
            streamInfo,
            lang: 'en',
            viewpoint: null,
            roles: [{ schemeIdUri: 'urn:mpeg:dash:role:2011', value: 'alternate' }],
            accessibility: [{ schemeIdUri: 'urn:mpeg:dash:role:2011', value: 'description' }],
            audioChannelConfiguration: [{ schemeIdUri: 'urn:mpeg:mpegB:cicp:ChannelConfiguration', value: '6' }],
            selectionPriority: 3
        };
        const esTrack = {
            id: 'esTrack',
            type: trackType,
            streamInfo,
            lang: 'es',
            viewpoint: null,
            roles: [ROLE_DUB],
            accessibility: [],
            audioChannelConfiguration: [STEREO],
            selectionPriority: 4
        };

        function addTracks(...tracks) {
            tracks.forEach((track) => mediaController.addTrack(track));
        }

        function applyInitialSettings(initialSettings) {
            if (initialSettings) {
                mediaController.setInitialSettings(trackType, initialSettings);
            }
            mediaController.setInitialMediaSettingsForType(trackType, streamInfo);
            return mediaController.getCurrentTrackFor(trackType, streamInfo.id);
        }

        it('selects the track that matches the language when no track matches the viewpoint as well', () => {
            addTracks(frTrack, qtzTrack);

            const currentTrack = applyInitialSettings({
                lang: 'qtz',
                viewpoint: { schemeIdUri: 'test:scheme:2023', value: 'vp1' }
            });

            expect(currentTrack).toBe(qtzTrack);
        });

        describe('tracks without segments yet', () => {
            function setTracksWithContent(...tracksWithContent) {
                mediaController.setConfig({
                    adapter: { getMediaInfoListsContent: (track) => tracksWithContent.includes(track) }
                });
            }

            it('skips a track of the preferred language that has no segments yet if another track has segments', () => {
                setTracksWithContent(frTrack);
                addTracks(frTrack, esTrack);

                expect(applyInitialSettings({ lang: 'es' })).toBe(frTrack);
            });

            it('selects the track of the preferred language if no track has segments yet', () => {
                setTracksWithContent();
                addTracks(frTrack, esTrack);

                expect(applyInitialSettings({ lang: 'es' })).toBe(esTrack);
            });

            it('chooses among the tracks with segments by the other settings', () => {
                setTracksWithContent(frTrack, enTrack);
                addTracks(esTrack, frTrack, enTrack);

                expect(applyInitialSettings({ lang: 'en' })).toBe(enTrack);
            });
        });

        it('selects the track with the integer id of the settings before the language', () => {
            addTracks(qtzTrack, esTrack, frTrack, enTrack, enADTrack);

            expect(applyInitialSettings({ id: 2, lang: 'es' })).toBe(enTrack);
        });

        it('selects the track with the string id of the settings before the language', () => {
            addTracks(qtzTrack, esTrack, frTrack, enTrack, enADTrack);

            expect(applyInitialSettings({ id: 'esTrack', lang: 'en' })).toBe(esTrack);
        });

        describe('codec', () => {
            const aacTrack = createTrack({
                id: 'aac',
                lang: 'de',
                audioChannelConfiguration: [{ schemeIdUri: 'urn:mpeg:dash:23003:3:audio_channel_configuration:2011', value: '2' }],
                codec: 'audio/mp4;codecs="mp4a.40.2"'
            });
            const ec3Track = createTrack({
                id: 'ec3',
                lang: 'de',
                audioChannelConfiguration: [{ schemeIdUri: 'tag:dolby.com,2014:dash:audio_channel_configuration:2011', value: 'F801' }],
                codec: 'audio/mp4;codecs="ec-3"'
            });

            it('selects the track with the codec of the settings', () => {
                addTracks(aacTrack, ec3Track);

                expect(applyInitialSettings({ codec: 'audio/mp4;codecs="ec-3"' })).toBe(ec3Track);
            });

            it('ignores the codec of the settings when no track matches it', () => {
                addTracks(aacTrack);

                expect(applyInitialSettings({ codec: 'audio/mp4;codecs="ec-3"' })).toBe(aacTrack);
            });
        });

        describe('language preferences', () => {
            const languageTags = ['en-US', 'en', 'en-GB', 'de-AT', 'de-DE', 'es'];

            beforeEach(() => {
                languageTags.forEach((lang, index) => {
                    mediaController.addTrack(createTrack({
                        id: index + 1,
                        lang,
                        viewpoint: [{ schemeIdUri: 'test:scheme:2023', value: 'vp1' }]
                    }));
                });
            });

            [
                { name: 'a 2-letter language code', pref: 'en', expectedLang: 'en' },
                { name: 'a 3-letter language code', pref: 'eng', expectedLang: 'en' },
                { name: 'an available regional language code (en-US)', pref: 'en-US', expectedLang: 'en-US' },
                { name: 'an available regional language code (en-GB)', pref: 'en-GB', expectedLang: 'en-GB' },
                { name: 'an unavailable regional tag with an available non-regional track', pref: 'en-AU', expectedLang: 'en' },
                { name: 'a language without region', pref: 'de', expectedLang: 'de-AT' },
                { name: 'an unavailable regional tag with only regional tracks', pref: 'de-CH', expectedLang: 'de-AT' },
                { name: 'an unavailable regional tag (es-AR)', pref: 'es-AR', expectedLang: 'es' },
                { name: 'a language RegExp (fr|en|qtz)', pref: /^(?:fr|en|qtz)$/, expectedLang: 'en' },
                { name: 'a language RegExp (fr|en-US|qtz)', pref: /^(?:fr|en-US|qtz)$/, expectedLang: 'en-US' },
                {
                    name: 'a language RegExp with optional subtags',
                    pref: /^(?:fr|de|qtz)(?:-[A-Za-z0-9]+)*$/,
                    expectedLang: 'de-AT'
                }
            ].forEach(({ name, pref, expectedLang }) => {
                it(`selects the ${expectedLang} track for ${name}`, () => {
                    expect(applyInitialSettings({ lang: pref }).lang).toBe(expectedLang);
                });
            });
        });

        [
            { name: 'a language and no accessibility', initialSettings: { lang: 'en' }, expected: enTrack },
            {
                name: 'a language and an empty accessibility',
                initialSettings: { lang: 'en', accessibility: [] },
                expected: enTrack
            },
            {
                name: 'a language and an accessibility',
                initialSettings: {
                    lang: 'en',
                    accessibility: { schemeIdUri: 'urn:mpeg:dash:role:2011', value: 'description' }
                },
                expected: enADTrack
            },
            {
                name: 'an accessibility that no track of the language has',
                initialSettings: {
                    lang: 'es',
                    accessibility: [{ schemeIdUri: 'urn:mpeg:dash:role:2011', value: 'description' }]
                },
                expected: esTrack
            }
        ].forEach(({ name, initialSettings, expected }) => {
            it(`selects the ${expected.lang} track with id ${expected.id} for ${name}`, () => {
                addTracks(enTrack, enADTrack, esTrack);
                expect(mediaController.getCurrentTrackFor(trackType, streamInfo.id)).toBeNull();

                expect(applyInitialSettings(initialSettings)).toBe(expected);
            });
        });

        it('selects the track with the viewpoint of the settings', () => {
            addTracks(frTrack, qtzTrack);

            expect(applyInitialSettings({ viewpoint: { schemeIdUri: 'test:scheme:2023', value: 'vp2' } })).toBe(qtzTrack);
        });

        it('reapplies the viewpoint of the last selected track when switching periods', () => {
            const frontTrack = createTrack({ id: 0, viewpoint: [{ schemeIdUri: 'test:scheme:2023', value: 'front' }] });
            const rearTrack = createTrack({ id: 1, viewpoint: [{ schemeIdUri: 'test:scheme:2023', value: 'rear' }] });
            addTracks(frontTrack, rearTrack);
            mediaController.setTrack(rearTrack);

            expect(applyInitialSettings()).toBe(rearTrack);
        });

        it('selects the track with the role of the settings', () => {
            addTracks(enTrack, esTrack, enADTrack);

            expect(applyInitialSettings({ role: ROLE_DUB })).toBe(esTrack);
        });

        it('keeps the last selected track instead of new initial settings when switching periods', () => {
            addTracks(frTrack, qtzTrack);
            expect(applyInitialSettings({ lang: 'fr' })).toBe(frTrack);

            expect(applyInitialSettings({ lang: 'qtz' })).toBe(frTrack);
        });

        it('applies new initial settings when switching periods with saveLastMediaSettingsForCurrentStreamingSession disabled', () => {
            settings.update({ streaming: { saveLastMediaSettingsForCurrentStreamingSession: false } });
            addTracks(frTrack, qtzTrack);
            expect(applyInitialSettings({ lang: 'fr' })).toBe(frTrack);

            expect(applyInitialSettings({ lang: 'qtz' })).toBe(qtzTrack);
        });
    });

    describe('filterTracksBySettings with getAvailablePreferredLanguages', () => {
        const languageTags = ['en-US', 'en', 'en-GB', 'de-AT', 'de-DE', 'es'];

        function createLanguageTrack(lang, index) {
            return createTrack({ id: index + 1, lang, viewpoint: [{ schemeIdUri: 'test:scheme:2023', value: 'vp1' }] });
        }

        [
            { name: 'a 2-letter language code', pref: 'en', expectedLength: 1 },
            { name: 'a 3-letter language code', pref: 'eng', expectedLength: 1 },
            { name: 'a language tag in different case', pref: 'EN-us', expectedLength: 1 },
            { name: 'an available regional language code (en-US)', pref: 'en-US', expectedLength: 1 },
            { name: 'an available regional language code (en-GB)', pref: 'en-GB', expectedLength: 1 },
            { name: 'multiple language preferences', pref: ['en-GB', 'en'], expectedLength: 2 },
            { name: 'an unavailable regional tag with an available non-regional track', pref: 'en-AU', expectedLength: 1 },
            { name: 'a language without region', pref: 'de', expectedLength: 2 },
            { name: 'an unavailable regional tag with only regional tracks', pref: 'de-CH', expectedLength: 2 },
            { name: 'an available regional language code (de-DE)', pref: 'de-DE', expectedLength: 1 },
            { name: 'an unavailable regional tag (es-AR)', pref: 'es-AR', expectedLength: 1 },
            { name: 'an unavailable language', pref: 'fr', expectedLength: languageTags.length },
            { name: 'no preferred language', pref: undefined, expectedLength: languageTags.length }
        ].forEach(({ name, pref, expectedLength }) => {
            it(`keeps ${expectedLength} tracks for ${name}`, () => {
                const trackList = languageTags.map(createLanguageTrack);
                const lang = mediaController.getAvailablePreferredLanguages(trackList, { lang: pref });

                const filteredTracks = mediaController.filterTracksBySettings(
                    trackList, mediaController.matchSettingsLang, { lang }
                );

                expect(filteredTracks).toHaveLength(expectedLength);
            });
        });

        [
            { name: 'matches an extlang track for its macrolanguage', pref: 'zh', langs: ['zh-cmn', 'en'], expected: ['zh-cmn'] },
            { name: 'matches a regional track for its language', pref: 'nl', langs: ['nl-NL', 'en'], expected: ['nl-NL'] },
            {
                name: 'prefers tracks more specific than the preference',
                pref: 'cmn',
                langs: ['zh-cmn-Hans-CN', 'zh-yue'],
                expected: ['zh-cmn-Hans-CN']
            },
            {
                name: 'prefers the longest less specific track',
                pref: 'zh-Hant-TW',
                langs: ['zh-Hant', 'zh-Hans', 'zh'],
                expected: ['zh-Hant']
            },
            { name: 'keeps a missing preference', pref: undefined, langs: ['en'], expected: undefined },
            {
                name: 'ignores non-string entries in a preference array',
                pref: [/^en/, 42, 'de'],
                langs: ['en', 'de-DE'],
                expected: ['de-DE']
            }
        ].forEach(({ name, pref, langs, expected }) => {
            it(`getAvailablePreferredLanguages ${name}`, () => {
                expect(mediaController.getAvailablePreferredLanguages(langs.map(createLanguageTrack), { lang: pref }))
                    .toEqual(expected);
            });
        });
    });

    describe('matchSettings', () => {
        function createTextTrack(lang) {
            return {
                lang,
                index: 0,
                type: Constants.TEXT,
                roles: [],
                viewpoint: [],
                accessibility: [],
                audioChannelConfiguration: []
            };
        }

        it('matches equivalent normalized language tags', () => {
            expect(mediaController.matchSettings({ lang: 'eng-us' }, createTextTrack('en-US'))).toBe(true);
        });

        it('matches a language from the resolved preference list', () => {
            expect(mediaController.matchSettings({ lang: ['en-US', 'en-GB'] }, createTextTrack('en-GB'))).toBe(true);
        });

        it('matches a track using a language RegExp preference', () => {
            expect(mediaController.matchSettings({ lang: /^(?:en-US|en-GB)$/ }, createTextTrack('en-GB'))).toBe(true);
        });

        it('does not match a different regional language tag', () => {
            expect(mediaController.matchSettings({ lang: 'en' }, createTextTrack('en-US'))).toBe(false);
        });

        it('matches a track without language when the resolved preference is empty', () => {
            const lang = mediaController.getAvailablePreferredLanguages([createTextTrack('')], { lang: '' });

            expect(mediaController.matchSettings({ lang }, createTextTrack(''))).toBe(true);
        });
    });

    describe('selectInitialTrack', () => {
        // selectInitialTrack falls back to the first track, so each case runs with the tracks in both orders: a track
        // chosen on its merits is selected in both, at index 0 for [a, b] and at index 1 for [b, a].
        const SELECTS_A = [0, 1];
        const SELECTS_FIRST_POSITION = [0, 0];

        function createMediaInfo(type, track, id) {
            const segmentSequenceProperties = (track.segmentSequenceProperties || []).map((data) => {
                const ssp = new SegmentSequenceProperties();
                ssp.init(data);
                return ssp;
            });
            return {
                id,
                type,
                bitrateList: track.bitrateList,
                representationCount: track.bitrateList.length,
                audioChannelConfiguration: track.audioChannelConfiguration || [],
                selectionPriority: !isNaN(track.selectionPriority) ? track.selectionPriority : 1,
                supplementalProperties: track.supplementalProperties || [],
                roles: track.roles || [],
                segmentSequenceProperties
            };
        }

        function selectInBothOrders(type, a, b) {
            return [[a, b], [b, a]].map((tracks) => {
                const mediaInfos = tracks.map((track, id) => createMediaInfo(type, track, id));
                return mediaInfos.indexOf(mediaController.selectInitialTrack(type, mediaInfos));
            });
        }

        function setSelectionMode(mode) {
            settings.update({ streaming: { selectionModeForInitialTrack: mode } });
        }

        describe('selectionPriority', () => {
            beforeEach(() => {
                setSelectionMode(Constants.TRACK_SELECTION_MODE_HIGHEST_BITRATE);
            });

            it('selects the track with the highest priority by default', () => {
                expect(selectInBothOrders(
                    Constants.VIDEO,
                    { bitrateList: [{ bandwidth: 1000 }], selectionPriority: 2 },
                    { bitrateList: [{ bandwidth: 2000 }], selectionPriority: 1 }
                )).toEqual(SELECTS_A);
            });

            it('selects the track with the highest bitrate when selectionPriority is ignored', () => {
                settings.update({ streaming: { ignoreSelectionPriority: true } });

                expect(selectInBothOrders(
                    Constants.VIDEO,
                    { bitrateList: [{ bandwidth: 2000 }], selectionPriority: 1 },
                    { bitrateList: [{ bandwidth: 1000 }], selectionPriority: 2 }
                )).toEqual(SELECTS_A);
            });

            it('selects by the selection mode when both tracks have the same priority', () => {
                expect(selectInBothOrders(
                    Constants.VIDEO,
                    { bitrateList: [{ bandwidth: 1000 }, { bandwidth: 3000 }], selectionPriority: 1 },
                    { bitrateList: [{ bandwidth: 2000 }], selectionPriority: 1 }
                )).toEqual(SELECTS_A);
            });

            it('selects by the selection mode when no track signals a priority', () => {
                expect(selectInBothOrders(
                    Constants.VIDEO,
                    { bitrateList: [{ bandwidth: 1000 }, { bandwidth: 3000 }] },
                    { bitrateList: [{ bandwidth: 2000 }] }
                )).toEqual(SELECTS_A);
            });
        });

        describe('prioritizeRoleMain', () => {
            beforeEach(() => {
                settings.update({
                    streaming: {
                        selectionModeForInitialTrack: Constants.TRACK_SELECTION_MODE_HIGHEST_BITRATE,
                        prioritizeRoleMain: true
                    }
                });
            });

            it('selects the track with role main when no selectionPriority is provided', () => {
                expect(selectInBothOrders(
                    Constants.VIDEO,
                    { bitrateList: [{ bandwidth: 1000 }], roles: [ROLE_MAIN] },
                    { bitrateList: [{ bandwidth: 2000 }], roles: [ROLE_DUB] }
                )).toEqual(SELECTS_A);
            });

            it('selects the track with role main when the other track has no role', () => {
                expect(selectInBothOrders(
                    Constants.VIDEO,
                    { bitrateList: [{ bandwidth: 1000 }], roles: [ROLE_MAIN] },
                    { bitrateList: [{ bandwidth: 2000 }], roles: [] }
                )).toEqual(SELECTS_A);
            });

            it('selects the track with role main among multiple role descriptors', () => {
                expect(selectInBothOrders(
                    Constants.VIDEO,
                    { bitrateList: [{ bandwidth: 1000 }], roles: [ROLE_MAIN, ROLE_DUB] },
                    { bitrateList: [{ bandwidth: 2000 }], roles: [ROLE_DUB] }
                )).toEqual(SELECTS_A);
            });

            it('selects the track without role when the other track has a role other than main', () => {
                expect(selectInBothOrders(
                    Constants.VIDEO,
                    { bitrateList: [{ bandwidth: 1000 }], roles: [] },
                    { bitrateList: [{ bandwidth: 2000 }], roles: [ROLE_DUB] }
                )).toEqual(SELECTS_A);
            });

            it('does not treat a track without role as main when assumeDefaultRoleAsMain is disabled', () => {
                settings.update({ streaming: { assumeDefaultRoleAsMain: false } });

                expect(selectInBothOrders(
                    Constants.VIDEO,
                    { bitrateList: [{ bandwidth: 2000 }], roles: [ROLE_DUB] },
                    { bitrateList: [{ bandwidth: 1000 }], roles: [] }
                )).toEqual(SELECTS_A);
            });

            it('selects by selectionPriority before role main', () => {
                expect(selectInBothOrders(
                    Constants.VIDEO,
                    { bitrateList: [{ bandwidth: 1000 }], roles: [ROLE_DUB], selectionPriority: 2 },
                    { bitrateList: [{ bandwidth: 2000 }], roles: [ROLE_MAIN], selectionPriority: 1 }
                )).toEqual(SELECTS_A);
            });

            it('selects by the selection mode when prioritizeRoleMain is disabled', () => {
                settings.update({ streaming: { prioritizeRoleMain: false } });

                expect(selectInBothOrders(
                    Constants.VIDEO,
                    { bitrateList: [{ bandwidth: 2000 }], roles: [ROLE_DUB] },
                    { bitrateList: [{ bandwidth: 1000 }], roles: [ROLE_MAIN] }
                )).toEqual(SELECTS_A);
            });
        });

        describe('"highestBitrate" mode', () => {
            beforeEach(() => {
                setSelectionMode(Constants.TRACK_SELECTION_MODE_HIGHEST_BITRATE);
            });

            it('selects the track with the highest bitrate', () => {
                expect(selectInBothOrders(
                    Constants.VIDEO,
                    { bitrateList: [{ bandwidth: 2000 }] },
                    { bitrateList: [{ bandwidth: 1000 }] }
                )).toEqual(SELECTS_A);
            });

            it('keeps the bitrate limits of the mediaPlayerModel when a later config has none', () => {
                mediaController.setConfig({
                    mediaPlayerModel: { getAbrBitrateParameter: (name) => name === 'maxBitrate' ? 1 : -1 }
                });

                mediaController.setConfig({});

                expect(selectInBothOrders(
                    Constants.VIDEO,
                    { bitrateList: [{ bandwidth: 1000 }] },
                    { bitrateList: [{ bandwidth: 2000 }] }
                )).toEqual(SELECTS_A);
            });

            it('breaks a tie with "widestRange"', () => {
                expect(selectInBothOrders(
                    Constants.VIDEO,
                    { bitrateList: [{ bandwidth: 2000 }, { bandwidth: 1000 }] },
                    { bitrateList: [{ bandwidth: 2000 }] }
                )).toEqual(SELECTS_A);
            });

            it('selects the track with the highest bitrate when it has fewer representations', () => {
                expect(selectInBothOrders(
                    Constants.VIDEO,
                    { bitrateList: [{ bandwidth: 2100 }] },
                    { bitrateList: [{ bandwidth: 2000 }, { bandwidth: 1000 }] }
                )).toEqual(SELECTS_A);
            });
        });

        describe('"firstTrack" mode', () => {
            beforeEach(() => {
                setSelectionMode(Constants.TRACK_SELECTION_MODE_FIRST_TRACK);
            });

            [
                {
                    name: 'both tracks have one representation',
                    a: { bitrateList: [{ bandwidth: 1000 }] },
                    b: { bitrateList: [{ bandwidth: 2000 }] }
                },
                {
                    name: 'the other track has more representations',
                    a: { bitrateList: [{ bandwidth: 2000 }] },
                    b: { bitrateList: [{ bandwidth: 3000 }, { bandwidth: 1000 }] }
                },
                {
                    name: 'the first track has more representations',
                    a: { bitrateList: [{ bandwidth: 3000 }, { bandwidth: 1000 }] },
                    b: { bitrateList: [{ bandwidth: 2000 }] }
                }
            ].forEach(({ name, a, b }) => {
                it(`selects the first track when ${name}`, () => {
                    expect(selectInBothOrders(Constants.VIDEO, a, b)).toEqual(SELECTS_FIRST_POSITION);
                });
            });
        });

        describe('"highestEfficiency" mode', () => {
            beforeEach(() => {
                setSelectionMode(Constants.TRACK_SELECTION_MODE_HIGHEST_EFFICIENCY);
            });

            it('selects the track with the highest priority', () => {
                expect(selectInBothOrders(
                    Constants.VIDEO,
                    { bitrateList: [{ bandwidth: 2000, width: 1920, height: 1280 }], selectionPriority: 2 },
                    { bitrateList: [{ bandwidth: 1000, width: 1920, height: 1280 }], selectionPriority: 1 }
                )).toEqual(SELECTS_A);
            });

            it('selects the video track with the lowest bitrate among equal resolutions', () => {
                expect(selectInBothOrders(
                    Constants.VIDEO,
                    { bitrateList: [{ bandwidth: 1000, width: 1920, height: 1280 }] },
                    { bitrateList: [{ bandwidth: 2000, width: 1920, height: 1280 }] }
                )).toEqual(SELECTS_A);
            });

            it('selects the video track with the lowest bitrate per pixel among different resolutions', () => {
                expect(selectInBothOrders(
                    Constants.VIDEO,
                    { bitrateList: [{ bandwidth: 1000, width: 1920, height: 1280 }] },
                    { bitrateList: [{ bandwidth: 1000, width: 1280, height: 720 }] }
                )).toEqual(SELECTS_A);
            });

            it('does not prefer an audio track without audioChannelConfiguration', () => {
                expect(selectInBothOrders(
                    Constants.AUDIO,
                    { bitrateList: [{ bandwidth: 128 }], audioChannelConfiguration: [STEREO] },
                    { bitrateList: [{ bandwidth: 96 }] }
                )).toEqual(SELECTS_A);
            });

            it('selects the audio track with the lowest bitrate per channel for equal channel configurations', () => {
                expect(selectInBothOrders(
                    Constants.AUDIO,
                    { bitrateList: [{ bandwidth: 96 }], audioChannelConfiguration: [STEREO] },
                    { bitrateList: [{ bandwidth: 128 }], audioChannelConfiguration: [STEREO] }
                )).toEqual(SELECTS_A);
            });

            it('selects the audio track with the lowest bitrate per channel for different channel configurations', () => {
                expect(selectInBothOrders(
                    Constants.AUDIO,
                    {
                        bitrateList: [{ bandwidth: 2000 }],
                        audioChannelConfiguration: [{ schemeIdUri: 'urn:mpeg:mpegB:cicp:ChannelConfiguration', value: '6' }]
                    },
                    { bitrateList: [{ bandwidth: 1000 }], audioChannelConfiguration: [STEREO] }
                )).toEqual(SELECTS_A);
            });

            it('counts 16 channels for an audio track with the JOC extension', () => {
                expect(selectInBothOrders(
                    Constants.AUDIO,
                    {
                        bitrateList: [{ bandwidth: 768 }],
                        audioChannelConfiguration: [{
                            schemeIdUri: 'tag:dolby.com,2014:dash:audio_channel_configuration:2011',
                            value: 'F8016'
                        }],
                        supplementalProperties: [{
                            schemeIdUri: 'tag:dolby.com,2018:dash:EC3_ExtensionType:2018',
                            value: 'JOC'
                        }]
                    },
                    { bitrateList: [{ bandwidth: 128 }], audioChannelConfiguration: [STEREO] }
                )).toEqual(SELECTS_A);
            });

            it('breaks a tie with "highestBitrate"', () => {
                expect(selectInBothOrders(
                    Constants.VIDEO,
                    { bitrateList: [{ bandwidth: 2000, width: 2000, height: 1000 }] },
                    { bitrateList: [{ bandwidth: 1000, width: 1000, height: 1000 }] }
                )).toEqual(SELECTS_A);
            });
        });

        describe('"widestRange" mode', () => {
            beforeEach(() => {
                setSelectionMode(Constants.TRACK_SELECTION_MODE_WIDEST_RANGE);
            });

            it('selects the track with the most bitrates', () => {
                expect(selectInBothOrders(
                    Constants.VIDEO,
                    { bitrateList: [{ bandwidth: 2000 }, { bandwidth: 1000 }] },
                    { bitrateList: [{ bandwidth: 2000 }] }
                )).toEqual(SELECTS_A);
            });

            it('breaks a tie with "highestBitrate"', () => {
                expect(selectInBothOrders(
                    Constants.VIDEO,
                    { bitrateList: [{ bandwidth: 3000 }, { bandwidth: 2000 }] },
                    { bitrateList: [{ bandwidth: 2000 }, { bandwidth: 1000 }] }
                )).toEqual(SELECTS_A);
            });
        });

        describe('"lowestStartupDelay" mode', () => {
            const BOOTSTRAP_SSP = [{ cadence: 1, sapType: 0 }];

            beforeEach(() => {
                setSelectionMode(Constants.TRACK_SELECTION_MODE_LOWEST_STARTUP_DELAY);
            });

            it('selects the first track when both tracks are identical', () => {
                expect(selectInBothOrders(
                    Constants.VIDEO,
                    { bitrateList: [{ bandwidth: 1000, width: 1920, height: 1280 }] },
                    { bitrateList: [{ bandwidth: 1000, width: 1920, height: 1280 }] }
                )).toEqual(SELECTS_FIRST_POSITION);
            });

            it('selects the track with the highest priority over a track with SSP', () => {
                expect(selectInBothOrders(
                    Constants.VIDEO,
                    { bitrateList: [{ bandwidth: 2000, width: 1920, height: 1280 }], selectionPriority: 2 },
                    {
                        bitrateList: [{ bandwidth: 1000, width: 1920, height: 1280 }],
                        selectionPriority: 1,
                        segmentSequenceProperties: BOOTSTRAP_SSP
                    }
                )).toEqual(SELECTS_A);
            });

            it('selects the track with SSP over a more efficient track without', () => {
                expect(selectInBothOrders(
                    Constants.VIDEO,
                    {
                        bitrateList: [{ bandwidth: 2000, width: 1920, height: 1280 }],
                        segmentSequenceProperties: BOOTSTRAP_SSP
                    },
                    { bitrateList: [{ bandwidth: 1000, width: 1920, height: 1280 }] }
                )).toEqual(SELECTS_A);
            });

            it('selects the track whose SSP has the bootstrap cadence', () => {
                expect(selectInBothOrders(
                    Constants.VIDEO,
                    {
                        bitrateList: [{ bandwidth: 1000, width: 1920, height: 1280 }],
                        segmentSequenceProperties: BOOTSTRAP_SSP
                    },
                    {
                        bitrateList: [{ bandwidth: 1000, width: 1920, height: 1280 }],
                        segmentSequenceProperties: [{ cadence: 4, sapType: 0 }]
                    }
                )).toEqual(SELECTS_A);
            });

            it('selects the most efficient track when both tracks have bootstrap SSP', () => {
                expect(selectInBothOrders(
                    Constants.VIDEO,
                    {
                        bitrateList: [{ bandwidth: 1000, width: 1920, height: 1280 }],
                        segmentSequenceProperties: BOOTSTRAP_SSP
                    },
                    {
                        bitrateList: [{ bandwidth: 2000, width: 1920, height: 1280 }],
                        segmentSequenceProperties: BOOTSTRAP_SSP
                    }
                )).toEqual(SELECTS_A);
            });
        });

        describe('custom initial track selection function', () => {
            it('selects the track that the custom function returns', () => {
                setSelectionMode(Constants.TRACK_SELECTION_MODE_HIGHEST_BITRATE);
                customParametersModel.setCustomInitialTrackSelectionFunction((tracks) => {
                    const lowestBitrate = (track) => Math.min(...track.bitrateList.map(({ bandwidth }) => bandwidth));
                    const lowest = Math.min(...tracks.map(lowestBitrate));
                    return tracks.filter((track) => lowestBitrate(track) === lowest);
                });

                expect(selectInBothOrders(
                    Constants.VIDEO,
                    { bitrateList: [{ bandwidth: 1000 }, { bandwidth: 5000 }] },
                    { bitrateList: [{ bandwidth: 2000 }, { bandwidth: 8000 }] }
                )).toEqual(SELECTS_A);
            });
        });
    });
});
