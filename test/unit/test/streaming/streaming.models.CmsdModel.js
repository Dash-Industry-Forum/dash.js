import { describe, it, beforeEach, expect, vi } from 'vite-plus/test';
import CmsdModel from '../../../../src/streaming/models/CmsdModel.js';
import Debug from '../../../../src/core/Debug.js';
import EventBus from '../../../../src/core/EventBus.js';
import Events from '../../../../src/core/events/Events.js';

const CMSD_STATIC = 'cmsd-static';
const CMSD_DYNAMIC = 'cmsd-dynamic';

describe('CmsdModel', () => {
    let context;
    let logger;

    function createUnderTest() {
        return CmsdModel(context).getInstance();
    }

    function dynamicHeader(params) {
        return { [CMSD_DYNAMIC]: `"cdn";${params}` };
    }

    beforeEach(() => {
        context = {};
        logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn() };
        vi.spyOn(Debug(context).getInstance(), 'getLogger').mockReturnValue(logger);
    });

    describe('parseResponseHeaders', () => {
        it('returns no params when the response has no CMSD headers', () => {
            const cmsdModel = createUnderTest();

            const result = cmsdModel.parseResponseHeaders({ 'content-type': 'video/mp4' }, 'video');

            expect(result).toEqual({ static: null, dynamic: null });
        });

        it('returns the decoded CMSD-Static params', () => {
            const cmsdModel = createUnderTest();

            const result = cmsdModel.parseResponseHeaders({ [CMSD_STATIC]: 'ot=v,sf=d,st=v,du,v=1' }, 'video');

            expect(result.static).toEqual({ ot: 'v', sf: 'd', st: 'v', du: true, v: 1 });
            expect(result.dynamic).toBeNull();
        });

        it('dispatches the CMSD-Static params', () => {
            const onStaticHeader = vi.fn();
            EventBus(context).getInstance().on(Events.CMSD_STATIC_HEADER, onStaticHeader);
            const cmsdModel = createUnderTest();

            cmsdModel.parseResponseHeaders({ [CMSD_STATIC]: 'ot=v,du' }, 'video');

            expect(onStaticHeader).toHaveBeenCalledOnce();
            expect(onStaticHeader).toHaveBeenCalledWith(expect.objectContaining({ ot: 'v', du: true }));
        });

        it('does not add the event type to the returned CMSD-Static params', () => {
            const onStaticHeader = vi.fn();
            EventBus(context).getInstance().on(Events.CMSD_STATIC_HEADER, onStaticHeader);
            const cmsdModel = createUnderTest();

            const result = cmsdModel.parseResponseHeaders({ [CMSD_STATIC]: 'ot=v' }, 'video');

            expect(onStaticHeader).toHaveBeenCalledWith(expect.objectContaining({
                ot: 'v',
                type: Events.CMSD_STATIC_HEADER
            }));
            expect(result.static).toEqual({ ot: 'v' });
        });

        it('returns the params of the last CMSD-Dynamic entry, written by the hop closest to the client', () => {
            const cmsdModel = createUnderTest();

            const result = cmsdModel.parseResponseHeaders({
                [CMSD_DYNAMIC]: '"origin";etp=200;rtt=30, "edge";etp=100;mb=5000'
            }, 'video');

            expect(result).toEqual({ static: null, dynamic: { etp: 100, mb: 5000 } });
        });

        it('returns empty dynamic params for an empty CMSD-Dynamic header', () => {
            const cmsdModel = createUnderTest();

            const result = cmsdModel.parseResponseHeaders({ [CMSD_DYNAMIC]: '' }, 'video');

            expect(result.dynamic).toEqual({});
            expect(logger.error).not.toHaveBeenCalled();
        });

        it('logs an error and returns no static params for an invalid CMSD-Static header', () => {
            const onStaticHeader = vi.fn();
            EventBus(context).getInstance().on(Events.CMSD_STATIC_HEADER, onStaticHeader);
            const cmsdModel = createUnderTest();

            const result = cmsdModel.parseResponseHeaders({ [CMSD_STATIC]: 'ot=,,=x' }, 'video');

            expect(result.static).toBeUndefined();
            expect(logger.error).toHaveBeenCalledWith('Failed to parse CMSD-Static response header value:',
                expect.any(Error));
            expect(onStaticHeader).toHaveBeenCalledOnce();
        });

        it('logs an error and returns empty dynamic params for an invalid CMSD-Dynamic header', () => {
            const cmsdModel = createUnderTest();

            const result = cmsdModel.parseResponseHeaders({ [CMSD_DYNAMIC]: '"unterminated' }, 'video');

            expect(result.dynamic).toEqual({});
            expect(logger.error).toHaveBeenCalledWith('Failed to parse CMSD-Dynamic response header value:',
                expect.any(Error));
        });

        it('ignores CMSD header names that are not in lower case', () => {
            const cmsdModel = createUnderTest();

            const result = cmsdModel.parseResponseHeaders({ 'CMSD-Static': 'ot=v', 'CMSD-Dynamic': '"cdn";mb=500' });

            expect(result).toEqual({ static: null, dynamic: null });
            expect(cmsdModel.getMaxBitrate('video')).toBe(-1);
        });
    });

    describe('getters', () => {
        [
            { getter: 'getMaxBitrate', key: 'mb', none: -1 },
            { getter: 'getEstimatedThroughput', key: 'etp', none: null },
            { getter: 'getResponseDelay', key: 'rd', none: null },
            { getter: 'getRoundTripTime', key: 'rtt', none: null }
        ].forEach(({ getter, key, none }) => {
            describe(getter, () => {
                it(`returns ${none} before any CMSD-Dynamic header was received`, () => {
                    const cmsdModel = createUnderTest();

                    expect(cmsdModel[getter]('video')).toBe(none);
                });

                it(`returns the ${key} value received for the media type`, () => {
                    const cmsdModel = createUnderTest();

                    cmsdModel.parseResponseHeaders(dynamicHeader(`${key}=1234`), 'video');

                    expect(cmsdModel[getter]('video')).toBe(1234);
                    expect(cmsdModel[getter]('audio')).toBe(none);
                });

                it(`returns 0 when the ${key} value is 0`, () => {
                    const cmsdModel = createUnderTest();

                    cmsdModel.parseResponseHeaders(dynamicHeader(`${key}=0`), 'video');

                    expect(cmsdModel[getter]('video')).toBe(0);
                });

                it(`prefers an object-specific ${key}=0 over a nonzero stream-level value`, () => {
                    const cmsdModel = createUnderTest();

                    cmsdModel.parseResponseHeaders(dynamicHeader(`${key}=3000`));
                    cmsdModel.parseResponseHeaders(dynamicHeader(`${key}=0`), 'video');

                    expect(cmsdModel[getter]('video')).toBe(0);
                    expect(cmsdModel[getter]('audio')).toBe(3000);
                });
            });
        });
    });

    describe('object types', () => {
        [
            { mediaType: 'video', otherType: 'audio' },
            { mediaType: 'audio', otherType: 'text' },
            { mediaType: 'text', otherType: 'video' },
            { mediaType: 'image', otherType: 'video' }
        ].forEach(({ mediaType, otherType }) => {
            it(`stores the params of a ${mediaType} response for ${mediaType} only`, () => {
                const cmsdModel = createUnderTest();

                cmsdModel.parseResponseHeaders(dynamicHeader('mb=2000'), mediaType);

                expect(cmsdModel.getMaxBitrate(mediaType)).toBe(2000);
                expect(cmsdModel.getMaxBitrate(otherType)).toBe(-1);
            });
        });

        it('stores the params of media types without a CMSD object type under "other"', () => {
            const cmsdModel = createUnderTest();

            cmsdModel.parseResponseHeaders(dynamicHeader('mb=2000'), 'image');

            expect(cmsdModel.getMaxBitrate('application')).toBe(2000);
        });

        it('applies the params of a response without media type to all media types', () => {
            const cmsdModel = createUnderTest();

            cmsdModel.parseResponseHeaders(dynamicHeader('mb=3000;etp=900'));

            expect(cmsdModel.getMaxBitrate('video')).toBe(3000);
            expect(cmsdModel.getEstimatedThroughput('audio')).toBe(900);
        });

        it('prefers the value for the media type over the value for all media types', () => {
            const cmsdModel = createUnderTest();
            cmsdModel.parseResponseHeaders(dynamicHeader('mb=3000;etp=900'));

            cmsdModel.parseResponseHeaders(dynamicHeader('mb=1000'), 'video');

            expect(cmsdModel.getMaxBitrate('video')).toBe(1000);
            expect(cmsdModel.getEstimatedThroughput('video')).toBe(900);
            expect(cmsdModel.getMaxBitrate('audio')).toBe(3000);
        });

        [
            { ot: 'v', mediaType: 'video', requestType: 'audio' },
            { ot: 'a', mediaType: 'audio', requestType: 'video' },
            { ot: 'tt', mediaType: 'text', requestType: 'video' }
        ].forEach(({ ot, mediaType, requestType }) => {
            it(`stores the params for ${mediaType} when the CMSD-Static object type is ${ot}`, () => {
                const cmsdModel = createUnderTest();

                cmsdModel.parseResponseHeaders({ [CMSD_STATIC]: `ot=${ot}`, ...dynamicHeader('mb=500') }, requestType);

                expect(cmsdModel.getMaxBitrate(mediaType)).toBe(500);
                expect(cmsdModel.getMaxBitrate(requestType)).toBe(-1);
            });
        });

        it('falls back to the media type when the CMSD-Static header has no object type', () => {
            const cmsdModel = createUnderTest();

            cmsdModel.parseResponseHeaders({ [CMSD_STATIC]: 'du', ...dynamicHeader('mb=500') }, 'video');

            expect(cmsdModel.getMaxBitrate('video')).toBe(500);
        });
    });

    describe('updating params', () => {
        it('drops the non-persistent params of the object type with the next response and keeps mb', () => {
            const cmsdModel = createUnderTest();
            cmsdModel.parseResponseHeaders(dynamicHeader('mb=2000;etp=900;rd=40;rtt=30'), 'video');

            cmsdModel.parseResponseHeaders({}, 'video');

            expect(cmsdModel.getMaxBitrate('video')).toBe(2000);
            expect(cmsdModel.getEstimatedThroughput('video')).toBeNull();
            expect(cmsdModel.getResponseDelay('video')).toBeNull();
            expect(cmsdModel.getRoundTripTime('video')).toBeNull();
        });

        it('keeps the params of other object types', () => {
            const cmsdModel = createUnderTest();
            cmsdModel.parseResponseHeaders(dynamicHeader('etp=900'), 'video');

            cmsdModel.parseResponseHeaders(dynamicHeader('etp=100'), 'audio');

            expect(cmsdModel.getEstimatedThroughput('video')).toBe(900);
            expect(cmsdModel.getEstimatedThroughput('audio')).toBe(100);
        });

        it('merges new params into the persistent ones', () => {
            const cmsdModel = createUnderTest();
            cmsdModel.parseResponseHeaders(dynamicHeader('mb=2000;etp=900'), 'video');

            cmsdModel.parseResponseHeaders(dynamicHeader('etp=700'), 'video');

            expect(cmsdModel.getMaxBitrate('video')).toBe(2000);
            expect(cmsdModel.getEstimatedThroughput('video')).toBe(700);
        });

        it('overwrites a persistent param with a newly received value', () => {
            const cmsdModel = createUnderTest();
            cmsdModel.parseResponseHeaders(dynamicHeader('mb=2000'), 'video');

            cmsdModel.parseResponseHeaders(dynamicHeader('mb=1500'), 'video');

            expect(cmsdModel.getMaxBitrate('video')).toBe(1500);
        });
    });

    describe('reset', () => {
        it('drops all params, also the persistent ones', () => {
            const cmsdModel = createUnderTest();
            cmsdModel.parseResponseHeaders(dynamicHeader('mb=2000;etp=900'), 'video');

            cmsdModel.reset();

            expect(cmsdModel.getMaxBitrate('video')).toBe(-1);
            expect(cmsdModel.getEstimatedThroughput('video')).toBeNull();
        });
    });

    describe('initialize and setConfig', () => {
        it('keep the received params', () => {
            const cmsdModel = createUnderTest();
            cmsdModel.parseResponseHeaders(dynamicHeader('mb=2000'), 'video');

            cmsdModel.initialize();
            cmsdModel.setConfig({});

            expect(cmsdModel.getMaxBitrate('video')).toBe(2000);
        });
    });
});
