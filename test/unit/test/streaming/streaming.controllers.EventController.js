import { describe, it, beforeEach, afterEach, expect, vi } from 'vite-plus/test';
import EventController from '../../../../src/streaming/controllers/EventController.js';
import EventBus from '../../../../src/core/EventBus.js';
import MediaPlayerEvents from '../../../../src/streaming/MediaPlayerEvents.js';
import Settings from '../../../../src/core/Settings.js';
import PlaybackControllerMock from '../../mocks/PlaybackControllerMock.js';
import ManifestUpdaterMock from '../../mocks/ManifestUpdaterMock.js';
import { uint8ArrayFromOtherWindow } from '../../helpers/OtherWindow.js';

describe('EventController', () => {
    const SCHEME_ID_URI = 'schemeIdUri';
    const PERIOD_ID = 'periodId';
    const MANIFEST_EXPIRED_EVENT = {
        duration: 0,
        calculatedPresentationTime: 30,
        id: 1819112295,
        messageData: {},
        eventStream: {
            adaptionSet: null,
            representation: null,
            period: null,
            timescale: 48000,
            value: '1',
            schemeIdUri: 'urn:mpeg:dash:event:2012'
        },
        presentationTimeDelta: 0
    };

    let context;
    let eventBus;
    let settings;
    let playbackControllerMock;
    let eventController;

    function createEvent({ schemeIdUri = SCHEME_ID_URI, value, ...fields } = {}) {
        return {
            eventStream: { timescale: 1, schemeIdUri, value, period: { id: PERIOD_ID } },
            id: 'event0',
            calculatedPresentationTime: 0,
            ...fields
        };
    }

    function listenTo(schemeIdUri, mode) {
        const listener = vi.fn();
        eventBus.on(schemeIdUri, listener, null, mode ? { mode } : undefined);
        return listener;
    }

    function triggeredEvents(listener) {
        return listener.mock.calls.map(([e]) => e.event);
    }

    // Literal expectations: the triggered events are the objects passed in, so comparing with those would hide a
    // change made to them in place
    function idsAndValues(events) {
        return events.map(({ id, eventStream }) => [id, eventStream.value]);
    }

    function advanceOneRefresh() {
        vi.advanceTimersByTime(settings.get().streaming.events.eventControllerRefreshDelay);
    }

    beforeEach(() => {
        vi.useFakeTimers();
        context = {};
        eventBus = EventBus(context).getInstance();
        settings = Settings(context).getInstance();
        playbackControllerMock = new PlaybackControllerMock();
        eventController = EventController(context).getInstance();
    });

    afterEach(() => {
        eventController.reset();
        vi.useRealTimers();
    });

    describe('if not configured', () => {
        it.each(['start', 'addInbandEvents', 'addInlineEvents'])('throws when calling %s', (method) => {
            expect(eventController[method]).toThrow('setConfig function has to be called previously');
        });
    });

    describe('if configured', () => {
        beforeEach(() => {
            eventController.setConfig({
                manifestUpdater: new ManifestUpdaterMock(),
                playbackController: playbackControllerMock,
                settings
            });
        });

        describe('addInbandEvents', () => {
            it.each([
                ['with', { value: 'value' }],
                ['without', {}]
            ])('triggers a single inband event %s a value', (_, fields) => {
                const onEvent = listenTo(SCHEME_ID_URI);

                eventController.addInbandEvents([createEvent(fields)], PERIOD_ID);

                expect(triggeredEvents(onEvent).map(({ id }) => id)).toEqual(['event0']);
            });

            it('triggers two inband events with the same id and different values', () => {
                const onEvent = listenTo(SCHEME_ID_URI);
                const events = [createEvent({ value: 'value1' }), createEvent({ value: 'value2' })];

                eventController.addInbandEvents(events, PERIOD_ID);

                expect(idsAndValues(triggeredEvents(onEvent))).toEqual([['event0', 'value1'], ['event0', 'value2']]);
            });

            it('triggers two inband events with different ids and the same value', () => {
                const onEvent = listenTo(SCHEME_ID_URI);
                const events = [createEvent({ value: 'value1' }), createEvent({ value: 'value1', id: 'event1' })];

                eventController.addInbandEvents(events, PERIOD_ID);

                expect(idsAndValues(triggeredEvents(onEvent))).toEqual([['event0', 'value1'], ['event1', 'value1']]);
            });

            it('triggers two inband events with different scheme ids and the same id and value', () => {
                const onFirstEvent = listenTo('inbandEvent1');
                const onSecondEvent = listenTo('inbandEvent2');
                const events = [
                    createEvent({ schemeIdUri: 'inbandEvent1', value: 'value1' }),
                    createEvent({ schemeIdUri: 'inbandEvent2', value: 'value1' })
                ];

                eventController.addInbandEvents(events, PERIOD_ID);

                expect(idsAndValues(triggeredEvents(onFirstEvent))).toEqual([['event0', 'value1']]);
                expect(idsAndValues(triggeredEvents(onSecondEvent))).toEqual([['event0', 'value1']]);
                expect(triggeredEvents(onFirstEvent)[0].eventStream.schemeIdUri).toBe('inbandEvent1');
                expect(triggeredEvents(onSecondEvent)[0].eventStream.schemeIdUri).toBe('inbandEvent2');
            });

            it('triggers only the first of two events with the same scheme id, value and id', () => {
                const onEvent = listenTo(SCHEME_ID_URI);
                const events = [
                    createEvent({ value: 'value1', messageData: '1' }),
                    createEvent({ value: 'value1', messageData: '2' })
                ];

                eventController.addInbandEvents(events, PERIOD_ID);

                expect(triggeredEvents(onEvent).map(({ messageData }) => messageData)).toEqual(['1']);
            });

            it('triggers an inband event in on-receive mode when added and in on-start mode at its presentation time', () => {
                const onReceive = listenTo(SCHEME_ID_URI, MediaPlayerEvents.EVENT_MODE_ON_RECEIVE);
                const onStart = listenTo(SCHEME_ID_URI, MediaPlayerEvents.EVENT_MODE_ON_START);

                eventController.addInbandEvents([createEvent({ calculatedPresentationTime: 20 })], PERIOD_ID);
                eventController.start();
                advanceOneRefresh();

                expect(triggeredEvents(onReceive).map(({ id }) => id)).toEqual(['event0']);
                expect(onStart).not.toHaveBeenCalled();

                playbackControllerMock.setTime(20);
                advanceOneRefresh();

                expect(triggeredEvents(onStart).map(({ id }) => id)).toEqual(['event0']);
            });

            it('does not trigger an inband event with unknown (NaN) duration whose presentation time has passed', () => {
                const onStart = listenTo(SCHEME_ID_URI, MediaPlayerEvents.EVENT_MODE_ON_START);
                playbackControllerMock.setTime(20);
                const event = createEvent({ calculatedPresentationTime: 10, duration: NaN });

                eventController.addInbandEvents([event], PERIOD_ID);
                eventController.start();
                advanceOneRefresh();

                expect(onStart).not.toHaveBeenCalled();
            });

            it('triggers MANIFEST_VALIDITY_CHANGED immediately for a manifest validity expiration event', () => {
                const onValidityChanged = listenTo(MediaPlayerEvents.MANIFEST_VALIDITY_CHANGED);

                eventController.addInbandEvents([MANIFEST_EXPIRED_EVENT], PERIOD_ID);

                expect(onValidityChanged).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
                    id: MANIFEST_EXPIRED_EVENT.id,
                    validUntil: MANIFEST_EXPIRED_EVENT.calculatedPresentationTime,
                    newDuration: MANIFEST_EXPIRED_EVENT.calculatedPresentationTime + MANIFEST_EXPIRED_EVENT.duration
                }));
            });

            it('does not trigger MANIFEST_VALIDITY_CHANGED again for an event with an id received before', () => {
                const onValidityChanged = listenTo(MediaPlayerEvents.MANIFEST_VALIDITY_CHANGED);

                eventController.addInbandEvents([MANIFEST_EXPIRED_EVENT], PERIOD_ID);
                eventController.addInbandEvents([MANIFEST_EXPIRED_EVENT], PERIOD_ID);

                expect(onValidityChanged).toHaveBeenCalledOnce();
            });

            [
                { title: 'a string', toMessageData: (url) => url },
                { title: 'a Uint8Array', toMessageData: (url) => new TextEncoder().encode(url) },
                {
                    title: 'a Uint8Array of another window',
                    toMessageData: (url) => uint8ArrayFromOtherWindow(new TextEncoder().encode(url))
                }
            ].forEach(({ title, toMessageData }) => {
                it(`sends the callback request to the URL of a callback event whose message data is ${title}`, () => {
                    const url = 'https://callback.example.com/event';
                    const open = vi.spyOn(XMLHttpRequest.prototype, 'open');
                    vi.spyOn(XMLHttpRequest.prototype, 'send').mockImplementation(() => {});
                    const event = createEvent({
                        schemeIdUri: 'urn:mpeg:dash:event:callback:2015',
                        value: 1,
                        messageData: toMessageData(url)
                    });

                    eventController.addInbandEvents([event], PERIOD_ID);
                    eventController.start();
                    advanceOneRefresh();

                    expect(open.mock.calls.map(([, requestUrl]) => requestUrl)).toEqual([url]);
                });
            });
        });

        describe('addInlineEvents', () => {
            it('triggers an added inline event', () => {
                const onEvent = listenTo(SCHEME_ID_URI);

                eventController.addInlineEvents([createEvent({ value: 'value' })], PERIOD_ID);
                eventController.start();
                advanceOneRefresh();

                expect(triggeredEvents(onEvent).map(({ id }) => id)).toEqual(['event0']);
            });

            it('replaces an inline event added twice and triggers the update once', () => {
                const onEvent = listenTo(SCHEME_ID_URI);
                const events = [createEvent({ messageData: '1' }), createEvent({ messageData: '2' })];

                eventController.addInlineEvents(events, PERIOD_ID);
                eventController.start();
                advanceOneRefresh();

                expect(triggeredEvents(onEvent).map(({ messageData }) => messageData)).toEqual(['2']);
            });

            it('triggers an inline event that has already started and is still running', () => {
                const onStart = listenTo(SCHEME_ID_URI, MediaPlayerEvents.EVENT_MODE_ON_START);
                const event = createEvent({ calculatedPresentationTime: 10, duration: 20 });

                eventController.addInlineEvents([event], PERIOD_ID);
                eventController.start();
                playbackControllerMock.setTime(20);
                advanceOneRefresh();

                expect(triggeredEvents(onStart).map(({ id }) => id)).toEqual(['event0']);
            });

            it('does not trigger an inline event whose start plus duration has already passed', () => {
                const onStart = listenTo(SCHEME_ID_URI, MediaPlayerEvents.EVENT_MODE_ON_START);
                const event = createEvent({ calculatedPresentationTime: 10, duration: 5 });

                eventController.addInlineEvents([event], PERIOD_ID);
                eventController.start();
                playbackControllerMock.setTime(20);
                advanceOneRefresh();

                expect(onStart).not.toHaveBeenCalled();
                expect(eventController.getInlineEvents()).toEqual({});
            });

            it('triggers an inline event in on-receive mode only once when added twice', () => {
                const onReceive = listenTo(SCHEME_ID_URI, MediaPlayerEvents.EVENT_MODE_ON_RECEIVE);
                const events = [createEvent({ calculatedPresentationTime: 10, duration: 5 })];

                eventController.addInlineEvents(events, PERIOD_ID);
                eventController.addInlineEvents(events, PERIOD_ID);

                expect(onReceive).toHaveBeenCalledOnce();
            });
        });
    });
});
