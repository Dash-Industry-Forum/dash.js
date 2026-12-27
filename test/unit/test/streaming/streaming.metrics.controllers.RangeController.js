import { describe, it, beforeEach, afterEach, expect, vi } from 'vite-plus/test';
import RangeController from '../../../../src/streaming/metrics/controllers/RangeController.js';

describe('RangeController', () => {
    let context;
    let mediaElement;

    function createUnderTest(overrides = {}) {
        return RangeController(context).create({ mediaElement, ...overrides });
    }

    function range(starttime, duration, useWallClockTime = false) {
        return { starttime, duration, _useWallClockTime: useWallClockTime };
    }

    beforeEach(() => {
        context = {};
        mediaElement = { currentTime: 0 };
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    describe('isEnabled', () => {
        [
            { name: 'without ranges', ranges: undefined },
            { name: 'with an empty range list', ranges: [] }
        ].forEach(({ name, ranges }) => {
            it(`returns true ${name}`, () => {
                mediaElement.currentTime = 1000;
                const rangeController = createUnderTest();
                rangeController.initialize(ranges);

                const enabled = rangeController.isEnabled();

                expect(enabled).toBe(true);
            });
        });

        it('returns true without ranges when created without config', () => {
            const rangeController = RangeController(context).create();
            rangeController.initialize();

            const enabled = rangeController.isEnabled();

            expect(enabled).toBe(true);
        });

        [
            { currentTime: 9.9, expected: false },
            { currentTime: 10, expected: true },
            { currentTime: 29.9, expected: true },
            { currentTime: 30, expected: false },
            { currentTime: 45, expected: false },
            { currentTime: 50, expected: true },
            { currentTime: 60, expected: false }
        ].forEach(({ currentTime, expected }) => {
            it(`returns ${expected} at media time ${currentTime} for the ranges [10, 30) and [50, 60)`, () => {
                const rangeController = createUnderTest();
                rangeController.initialize([range(10, 20), range(50, 10)]);
                mediaElement.currentTime = currentTime;

                const enabled = rangeController.isEnabled();

                expect(enabled).toBe(expected);
            });
        });

        [
            { nowSeconds: 1099, expected: false },
            { nowSeconds: 1100, expected: true },
            { nowSeconds: 1120, expected: false }
        ].forEach(({ nowSeconds, expected }) => {
            it(`returns ${expected} at wall clock ${nowSeconds} s for the wall clock range [1100, 1120)`, () => {
                vi.useFakeTimers();
                vi.setSystemTime(nowSeconds * 1000);
                mediaElement.currentTime = 1110;
                const rangeController = createUnderTest();
                rangeController.initialize([range(1100, 20, true)]);

                const enabled = rangeController.isEnabled();

                expect(enabled).toBe(expected);
            });
        });

        it('takes the time base from the first range', () => {
            vi.useFakeTimers();
            vi.setSystemTime(5000 * 1000);
            mediaElement.currentTime = 15;
            const rangeController = createUnderTest();
            rangeController.initialize([range(10, 20, false), range(4000, 10, true)]);

            const enabled = rangeController.isEnabled();

            expect(enabled).toBe(true);
        });
    });

    describe('reset', () => {
        it('removes all ranges so reporting is enabled again', () => {
            mediaElement.currentTime = 100;
            const rangeController = createUnderTest();
            rangeController.initialize([range(10, 20)]);
            expect(rangeController.isEnabled()).toBe(false);

            rangeController.reset();

            expect(rangeController.isEnabled()).toBe(true);
        });
    });
});
