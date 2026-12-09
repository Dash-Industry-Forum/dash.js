import { describe, it, beforeEach, expect } from 'vite-plus/test';
import HandlerHelpers from '../../../../src/streaming/metrics/utils/HandlerHelpers.js';

describe('HandlerHelpers', () => {
    let context;

    function createUnderTest() {
        return HandlerHelpers(context).getInstance();
    }

    beforeEach(() => {
        context = {};
    });

    describe('reconstructFullMetricName', () => {
        [
            { key: 'BufferLevel', n: undefined, type: undefined, expected: 'BufferLevel' },
            { key: 'BufferLevel', n: '', type: 'MPD', expected: 'BufferLevel' },
            { key: 'BufferLevel', n: '500', type: undefined, expected: 'BufferLevel(500)' },
            { key: 'HttpList', n: '500', type: '', expected: 'HttpList(500)' },
            { key: 'HttpList', n: '500', type: 'MPD', expected: 'HttpList(500,MPD)' }
        ].forEach(({ key, n, type, expected }) => {
            it(`returns ${expected} for key ${key}, n "${n}" and type "${type}"`, () => {
                const handlerHelpers = createUnderTest();

                const name = handlerHelpers.reconstructFullMetricName(key, n, type);

                expect(name).toBe(expected);
            });
        });
    });

    describe('validateN', () => {
        [
            { n: undefined, message: 'missing n' },
            { n: '', message: 'missing n' },
            { n: 0, message: 'missing n' },
            { n: 'abc', message: 'n is NaN' },
            { n: '-5', message: 'n must be positive' },
            { n: -1, message: 'n must be positive' }
        ].forEach(({ n, message }) => {
            it(`throws "${message}" for ${JSON.stringify(n)}`, () => {
                const handlerHelpers = createUnderTest();

                expect(() => handlerHelpers.validateN(n)).toThrow(message);
            });
        });

        [
            { n: '500', expected: '500' },
            { n: 1, expected: 1 }
        ].forEach(({ n, expected }) => {
            it(`returns ${JSON.stringify(expected)} unchanged for a valid n ${JSON.stringify(n)}`, () => {
                const handlerHelpers = createUnderTest();

                const result = handlerHelpers.validateN(n);

                expect(result).toBe(expected);
            });
        });

        it('returns the string "0" that the metrics key parser produces for an n of 0', () => {
            const handlerHelpers = createUnderTest();

            const result = handlerHelpers.validateN('0');

            // Current behaviour, not the intended one (#5299): only the number 0 counts as missing, so an MPD key
            // like HttpList(0) starts a reporting interval of 0 ms
            expect(result).toBe('0');
        });
    });

    it('returns the same instance for the same context', () => {
        const handlerHelpers = createUnderTest();

        const other = HandlerHelpers(context).getInstance();

        expect(other).toBe(handlerHelpers);
    });
});
