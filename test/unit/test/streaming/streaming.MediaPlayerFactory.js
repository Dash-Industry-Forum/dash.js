import { describe, it, beforeEach, afterEach, expect, vi } from 'vite-plus/test';
import FactoryMaker from '../../../../src/core/FactoryMaker.js';

describe('MediaPlayerFactory', () => {
    const DASH_MIME_TYPE = 'application/dash+xml';
    const MANIFEST_URL = 'https://example.com/manifest.mpd';
    const MEDIA_SOURCE_GLOBALS = ['MediaSource', 'ManagedMediaSource', 'WebKitMediaSource'];
    let importCount = 0;
    let hadDashjs;
    let previousDashjs;
    let container;
    let removedGlobals;

    // The module runs its auto-create logic when it is evaluated. A unique query string makes the browser evaluate a
    // fresh copy for each call, so each test controls window.dashjs, document.readyState and the timers beforehand.
    async function loadFactory() {
        importCount++;
        const url = new URL('../../../../src/streaming/MediaPlayerFactory.js', import.meta.url);
        url.searchParams.set('instance', String(importCount));
        const module = await import(/* @vite-ignore */ url.href);
        return module.default;
    }

    function createPlayerStub() {
        const logger = { debug: vi.fn() };
        return {
            logger,
            initialize: vi.fn(),
            getDebug: vi.fn(() => ({ getLogger: () => logger }))
        };
    }

    // A context in which MediaPlayer(context).create() returns the given stub
    function createContextWith(player) {
        const context = {};
        FactoryMaker.extend('MediaPlayer', () => player, false, context);
        return context;
    }

    // Sources use data URLs and the DASH type, which browsers cannot play, so no media element loads anything
    function createVideoWithSources(sources, attributes = {}) {
        const video = document.createElement('video');
        Object.entries(attributes).forEach(([name, value]) => video.setAttribute(name, value));
        sources.forEach(({ type, src }) => {
            const source = document.createElement('source');
            source.type = type;
            source.src = src;
            video.appendChild(source);
        });
        return video;
    }

    function removeMediaSourceGlobals() {
        MEDIA_SOURCE_GLOBALS.forEach((name) => {
            const descriptor = Object.getOwnPropertyDescriptor(window, name);
            if (descriptor) {
                removedGlobals.push({ name, descriptor });
                delete window[name];
            }
        });
    }

    beforeEach(() => {
        vi.useFakeTimers();
        hadDashjs = Object.prototype.hasOwnProperty.call(window, 'dashjs');
        previousDashjs = window.dashjs;
        delete window.dashjs;
        removedGlobals = [];
        container = document.createElement('div');
        document.body.appendChild(container);
    });

    afterEach(() => {
        vi.useRealTimers();
        container.remove();
        removedGlobals.forEach(({ name, descriptor }) => Object.defineProperty(window, name, descriptor));
        if (hadDashjs) {
            window.dashjs = previousDashjs;
        } else {
            delete window.dashjs;
        }
    });

    describe('auto-create when the module is loaded', () => {
        it('scans the document at once when the page is loaded and dashjs is available', async () => {
            window.dashjs = {};
            const querySelectorAll = vi.spyOn(document, 'querySelectorAll');

            await loadFactory();

            expect(querySelectorAll).toHaveBeenCalledWith('[data-dashjs-player]');
            expect(querySelectorAll).toHaveBeenCalledWith(`source[type="${DASH_MIME_TYPE}"]`);
            expect(vi.getTimerCount()).toBe(0);
        });

        it('polls every 500 ms until dashjs is available when the page is already loaded', async () => {
            const factory = await loadFactory();
            const createAll = vi.spyOn(factory, 'createAll').mockReturnValue([]);

            vi.advanceTimersByTime(1000);
            const callsWithoutDashjs = createAll.mock.calls.length;
            window.dashjs = {};
            vi.advanceTimersByTime(500);
            const callsAfterNextPoll = createAll.mock.calls.length;
            vi.advanceTimersByTime(1000);

            expect(callsWithoutDashjs).toBe(0);
            expect(callsAfterNextPoll).toBe(1);
            expect(createAll).toHaveBeenCalledOnce();
            expect(vi.getTimerCount()).toBe(0);
        });

        it('waits for the load event when the page is still loading', async () => {
            vi.spyOn(document, 'readyState', 'get').mockReturnValue('loading');
            const addEventListener = vi.spyOn(window, 'addEventListener').mockImplementation(() => {});
            const removeEventListener = vi.spyOn(window, 'removeEventListener');
            const factory = await loadFactory();
            const createAll = vi.spyOn(factory, 'createAll').mockReturnValue([]);
            const [eventName, loadHandler] = addEventListener.mock.calls.find(([name]) => name === 'load');

            const callsBeforeLoad = createAll.mock.calls.length;
            loadHandler();

            expect(eventName).toBe('load');
            expect(callsBeforeLoad).toBe(0);
            expect(createAll).toHaveBeenCalledOnce();
            expect(removeEventListener).toHaveBeenCalledWith('load', loadHandler);
            expect(vi.getTimerCount()).toBe(0);
        });

        [
            { title: 'the page is loaded', readyState: 'complete' },
            { title: 'the page is still loading', readyState: 'loading' }
        ].forEach(({ title, readyState }) => {
            it(`does nothing when dashjs.skipAutoCreate is set and ${title}`, async () => {
                window.dashjs = { skipAutoCreate: true };
                vi.spyOn(document, 'readyState', 'get').mockReturnValue(readyState);
                const addEventListener = vi.spyOn(window, 'addEventListener');
                const querySelectorAll = vi.spyOn(document, 'querySelectorAll');

                await loadFactory();

                expect(querySelectorAll).not.toHaveBeenCalled();
                expect(addEventListener).not.toHaveBeenCalledWith('load', expect.any(Function));
                expect(vi.getTimerCount()).toBe(0);
            });
        });
    });

    describe('create', () => {
        let factory;
        let player;

        beforeEach(async () => {
            factory = await loadFactory();
            vi.clearAllTimers(); // the polling interval of the auto-create logic
            player = createPlayerStub();
        });

        [
            { title: 'no element', video: null },
            { title: 'a div element', video: { nodeName: 'DIV', src: MANIFEST_URL, querySelectorAll: () => [] } },
            { title: 'an audio element', video: { nodeName: 'AUDIO', src: MANIFEST_URL, querySelectorAll: () => [] } }
        ].forEach(({ title, video }) => {
            it(`returns null for ${title}, even with a source`, () => {
                const result = factory.create(video, null, createContextWith(player));

                expect(result).toBe(null);
                expect(player.initialize).not.toHaveBeenCalled();
            });
        });

        it('returns the player that is already stored on the video element', () => {
            const existing = { id: 'existing-player' };
            const video = createVideoWithSources([{ type: DASH_MIME_TYPE, src: 'data:,a' }]);
            video._dashjs_player = existing;

            const result = factory.create(video, null, createContextWith(player));

            expect(result).toBe(existing);
            expect(player.initialize).not.toHaveBeenCalled();
        });

        it('initializes a player with the given source and the autoplay flag of the video element', () => {
            const video = createVideoWithSources([]);
            video.autoplay = true;
            const source = { src: MANIFEST_URL };

            const result = factory.create(video, source, createContextWith(player));

            expect(result).toBe(player);
            expect(player.initialize).toHaveBeenCalledWith(video, MANIFEST_URL, true);
            expect(video._dashjs_player).toBe(player);
        });

        it('uses the first child source with the DASH type', () => {
            const video = createVideoWithSources([
                { type: 'video/x-unknown', src: 'data:,other' },
                { type: DASH_MIME_TYPE, src: 'data:,first' },
                { type: DASH_MIME_TYPE, src: 'data:,second' }
            ]);

            factory.create(video, null, createContextWith(player));

            expect(player.initialize).toHaveBeenCalledWith(video, 'data:,first', false);
        });

        it('uses the src of the video element when it has no DASH source', () => {
            const video = { nodeName: 'VIDEO', src: MANIFEST_URL, autoplay: false, querySelectorAll: () => [] };

            factory.create(video, null, createContextWith(player));

            expect(player.initialize).toHaveBeenCalledWith(video, MANIFEST_URL, false);
        });

        it('returns null when the video element has neither a DASH source nor a src', () => {
            const video = createVideoWithSources([{ type: 'video/x-unknown', src: 'data:,other' }]);

            const result = factory.create(video, null, createContextWith(player));

            expect(result).toBe(null);
            expect(player.initialize).not.toHaveBeenCalled();
            expect(video._dashjs_player).toBe(undefined);
        });

        [
            { title: 'its id', properties: { id: 'main-video', name: 'named' }, expected: 'main-video' },
            { title: 'its name without an id', properties: { name: 'named' }, expected: 'named' },
            { title: 'a generic name without id and name', properties: {}, expected: 'video element' }
        ].forEach(({ title, properties, expected }) => {
            it(`logs the conversion with ${title}`, () => {
                const video = { nodeName: 'VIDEO', querySelectorAll: () => [], ...properties };

                factory.create(video, { src: MANIFEST_URL }, createContextWith(player));

                expect(player.logger.debug).toHaveBeenCalledWith(
                    `Converted ${expected} to dash.js player and added content: ${MANIFEST_URL}`
                );
            });
        });

        it('keeps the logger of the first created player', () => {
            const secondPlayer = createPlayerStub();

            factory.create(createVideoWithSources([]), { src: MANIFEST_URL }, createContextWith(player));
            factory.create(createVideoWithSources([]), { src: MANIFEST_URL }, createContextWith(secondPlayer));

            expect(secondPlayer.getDebug).not.toHaveBeenCalled();
            expect(player.logger.debug).toHaveBeenCalledTimes(2);
        });

        it('creates a real MediaPlayer in a new context when no context is given', () => {
            removeMediaSourceGlobals(); // initialize() then stops early instead of loading the manifest
            const video = createVideoWithSources([{ type: DASH_MIME_TYPE, src: 'data:,manifest' }]);

            const result = factory.create(video);

            expect(typeof result.initialize).toBe('function');
            expect(typeof result.getDebug).toBe('function');
            expect(video._dashjs_player).toBe(result);
        });
    });

    describe('createAll', () => {
        let factory;

        beforeEach(async () => {
            factory = await loadFactory();
            vi.clearAllTimers(); // the polling interval of the auto-create logic
        });

        function addVideo(parent, sources, attributes, existingPlayer) {
            const video = createVideoWithSources(sources, attributes);
            video._dashjs_player = existingPlayer;
            parent.appendChild(video);
            return video;
        }

        it('returns the players of the elements marked with data-dashjs-player and of videos with DASH sources', () => {
            addVideo(container, [], { 'data-dashjs-player': '' }, 'marked-player');
            addVideo(container, [{ type: DASH_MIME_TYPE, src: 'data:,a' }], {}, 'source-player');
            addVideo(container, [{ type: 'video/x-unknown', src: 'data:,b' }], {}, 'ignored-player');

            const result = factory.createAll();

            expect(result).toEqual(['marked-player', 'source-player']);
        });

        it('finds the video element of a DASH source that is nested deeper', () => {
            const video = addVideo(container, [], {}, 'nested-player');
            const wrapper = document.createElement('div');
            const source = document.createElement('source');
            source.type = DASH_MIME_TYPE;
            source.src = 'data:,nested';
            wrapper.appendChild(source);
            video.appendChild(wrapper);

            const result = factory.createAll();

            expect(result).toEqual(['nested-player']);
        });

        it('uses the given selector and scope', () => {
            const scope = document.createElement('section');
            container.appendChild(scope);
            addVideo(scope, [], { class: 'dash-player' }, 'in-scope');
            addVideo(container, [], { class: 'dash-player' }, 'out-of-scope');
            addVideo(container, [{ type: DASH_MIME_TYPE, src: 'data:,a' }], {}, 'source-out-of-scope');

            const result = factory.createAll('.dash-player', scope);

            expect(result).toEqual(['in-scope']);
        });

        it('returns null entries for marked elements that cannot be converted', () => {
            container.appendChild(document.createElement('div')).setAttribute('data-dashjs-player', '');
            addVideo(container, [], { 'data-dashjs-player': '' }, undefined);

            const result = factory.createAll();

            // Current behaviour, not the intended one (#5311): documented to return the created MediaPlayer instances,
            // but elements that are not converted add null entries
            expect(result).toEqual([null, null]);
        });

        it('returns the same player twice for a marked video element that also has a DASH source', () => {
            addVideo(container, [{ type: DASH_MIME_TYPE, src: 'data:,a' }], { 'data-dashjs-player': '' }, 'player');

            const result = factory.createAll();

            expect(result).toEqual(['player', 'player']);
        });

        it('throws a TypeError for a DASH source that is not inside a video element', () => {
            const audio = document.createElement('audio');
            const source = document.createElement('source');
            source.type = DASH_MIME_TYPE;
            source.src = 'data:,audio';
            audio.appendChild(source);
            container.appendChild(audio);

            // Current behaviour, not the intended one (#5311): the search for the video element walks past the document
            // and reads nodeName of null instead of skipping the source
            expect(() => factory.createAll()).toThrow(TypeError);
        });

        it('creates and stores a real MediaPlayer for a video element without a player', () => {
            removeMediaSourceGlobals(); // initialize() then stops early instead of loading the manifest
            const video = addVideo(container, [{ type: DASH_MIME_TYPE, src: 'data:,manifest' }], {}, undefined);

            const result = factory.createAll();

            expect(result).toHaveLength(1);
            expect(result[0]).toBe(video._dashjs_player);
            expect(typeof result[0].initialize).toBe('function');
        });
    });
});
