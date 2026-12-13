import { describe, it, beforeEach, afterEach, expect, vi } from 'vite-plus/test';
import RNG from '../../../../src/streaming/metrics/utils/RNG.js';

describe('RNG', () => {
    const MAX_VALUE = 4294967295;
    // Uint32Array truncates, so a quarter and a half of MAX_VALUE are not exact.
    const QUARTER = Math.floor(MAX_VALUE / 4);
    const HALF = Math.floor(MAX_VALUE / 2);
    let context;
    let fills;
    let getRandomValues;

    function createUnderTest() {
        return RNG(context).getInstance();
    }

    // Each call of getRandomValues fills the array with the next row of fills.
    function stubCrypto(name = 'crypto') {
        let call = 0;
        getRandomValues = vi.fn((array) => {
            array.set(fills[call]);
            call += 1;
            return array;
        });
        vi.stubGlobal(name, { getRandomValues });
    }

    beforeEach(() => {
        context = {};
        fills = [
            [MAX_VALUE, 0, QUARTER, 1, 2, 3, 4, 5, 6, 7],
            [HALF, 0, 0, 0, 0, 0, 0, 0, 0, 0]
        ];
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    describe('with crypto', () => {
        beforeEach(() => {
            stubCrypto();
        });

        it('fills a buffer of ten 32-bit values once on creation', () => {
            createUnderTest();

            expect(getRandomValues).toHaveBeenCalledOnce();
            expect(getRandomValues.mock.calls[0][0]).toBeInstanceOf(Uint32Array);
            expect(getRandomValues.mock.calls[0][0]).toHaveLength(10);
        });

        it('returns the buffered values in order, scaled to [0, 1]', () => {
            const rng = createUnderTest();

            const values = [rng.random(), rng.random(), rng.random()];

            expect(values.slice(0, 2)).toEqual([1, 0]);
            expect(values[2]).toBeCloseTo(0.25, 8);
        });

        [
            { name: 'scales the value to [min, max]', args: [10, 20], expected: 12.5 },
            { name: 'uses 0 as min when min is missing', args: [undefined, 8], expected: 2 },
            { name: 'uses 1 as max when max is missing', args: [0.5], expected: 0.625 },
            // Current behaviour, not the intended one (#5299): a max of 0 is falsy and replaced by 1
            { name: 'uses 1 as max when max is 0', args: [-1, 0], expected: -0.5 }
        ].forEach(({ name, args, expected }) => {
            it(name, () => {
                fills[0][0] = QUARTER;
                const rng = createUnderTest();

                const value = rng.random(...args);

                expect(value).toBeCloseTo(expected, 8);
            });
        });

        it('refills the same buffer when all ten values are used', () => {
            const rng = createUnderTest();
            for (let i = 0; i < 10; i++) {
                rng.random();
            }

            const value = rng.random();

            expect(value).toBeCloseTo(0.5, 8);
            expect(getRandomValues).toHaveBeenCalledTimes(2);
            expect(getRandomValues.mock.calls[1][0]).toBe(getRandomValues.mock.calls[0][0]);
        });

        it('does not use Math.random', () => {
            const mathRandom = vi.spyOn(Math, 'random');
            const rng = createUnderTest();

            rng.random();

            expect(mathRandom).not.toHaveBeenCalled();
        });

        it('returns the same instance for the same context', () => {
            const rng = createUnderTest();

            const other = createUnderTest();

            expect(other).toBe(rng);
            expect(getRandomValues).toHaveBeenCalledOnce();
        });
    });

    it('uses msCrypto when crypto is not available', () => {
        vi.stubGlobal('crypto', undefined);
        stubCrypto('msCrypto');
        const rng = createUnderTest();

        const value = rng.random();

        expect(value).toBe(1);
        expect(getRandomValues).toHaveBeenCalledOnce();
    });

    it('falls back to Math.random when no crypto is available', () => {
        vi.stubGlobal('crypto', undefined);
        vi.stubGlobal('msCrypto', undefined);
        vi.spyOn(Math, 'random').mockReturnValue(0.25);
        const rng = createUnderTest();

        const value = rng.random(0, 4);

        expect(value).toBe(1);
    });
});
