import { describe, it, expect } from 'vite-plus/test';
import {
    checkParameterType,
    checkInteger,
    checkRange,
    checkIsVideoOrAudioType
} from '../../../../src/streaming/utils/SupervisorTools.js';
import Constants from '../../../../src/streaming/constants/Constants.js';

describe('SupervisorTools', () => {
    const NOT_AN_INTEGER_ERROR = Constants.BAD_ARGUMENT_ERROR + ' : argument is not an integer';
    const OUT_OF_RANGE_ERROR = Constants.BAD_ARGUMENT_ERROR + ' : argument out of range';

    // The checks throw strings, not Error objects, so the thrown value is compared directly
    function getThrown(check) {
        try {
            check();
        } catch (e) {
            return e;
        }
        return undefined;
    }

    describe('checkParameterType', () => {
        [
            { parameter: 'text', type: 'string' },
            { parameter: 1, type: 'number' },
            { parameter: false, type: 'boolean' },
            { parameter: {}, type: 'object' },
            { parameter: () => {}, type: 'function' }
        ].forEach(({ parameter, type }) => {
            it(`accepts a ${type} parameter when the type is ${type}`, () => {
                expect(getThrown(() => checkParameterType(parameter, type))).toBeUndefined();
            });
        });

        [
            { parameter: 1, type: 'string' },
            { parameter: '1', type: 'number' },
            { parameter: undefined, type: 'object' },
            { parameter: null, type: 'boolean' }
        ].forEach(({ parameter, type }) => {
            it(`throws the bad argument error for ${String(parameter)} when the type is ${type}`, () => {
                expect(getThrown(() => checkParameterType(parameter, type))).toBe(Constants.BAD_ARGUMENT_ERROR);
            });
        });
    });

    describe('checkInteger', () => {
        [0, 1, -3, 1e6].forEach((parameter) => {
            it(`accepts ${parameter}`, () => {
                expect(getThrown(() => checkInteger(parameter))).toBeUndefined();
            });
        });

        [null, undefined, NaN, 1.5, Infinity, 'a'].forEach((parameter) => {
            it(`throws the not-an-integer error for ${String(parameter)}`, () => {
                expect(getThrown(() => checkInteger(parameter))).toBe(NOT_AN_INTEGER_ERROR);
            });
        });

        [
            { title: 'a numeric string', parameter: '2' },
            { title: 'an empty string', parameter: '' },
            { title: 'a boolean', parameter: true }
        ].forEach(({ title, parameter }) => {
            it(`accepts ${title}`, () => {
                const thrown = getThrown(() => checkInteger(parameter));

                // Current behaviour, not the intended one (#5312): values that are not numbers pass the check because
                // isNaN() and % coerce them to an integer
                expect(thrown).toBeUndefined();
            });
        });
    });

    describe('checkRange', () => {
        [
            { parameter: 0, min: 0, max: 10 },
            { parameter: 5, min: 0, max: 10 },
            { parameter: 10, min: 0, max: 10 }
        ].forEach(({ parameter, min, max }) => {
            it(`accepts ${parameter} in [${min}, ${max}]`, () => {
                expect(getThrown(() => checkRange(parameter, min, max))).toBeUndefined();
            });
        });

        [
            { parameter: -1, min: 0, max: 10 },
            { parameter: 11, min: 0, max: 10 },
            { parameter: 0.5, min: 1, max: 1 }
        ].forEach(({ parameter, min, max }) => {
            it(`throws the out-of-range error for ${parameter} in [${min}, ${max}]`, () => {
                expect(getThrown(() => checkRange(parameter, min, max))).toBe(OUT_OF_RANGE_ERROR);
            });
        });
    });

    describe('checkIsVideoOrAudioType', () => {
        [Constants.VIDEO, Constants.AUDIO].forEach((type) => {
            it(`accepts ${type}`, () => {
                expect(getThrown(() => checkIsVideoOrAudioType(type))).toBeUndefined();
            });
        });

        [Constants.TEXT, 'Video', undefined, 1].forEach((type) => {
            it(`throws the bad argument error for ${String(type)}`, () => {
                expect(getThrown(() => checkIsVideoOrAudioType(type))).toBe(Constants.BAD_ARGUMENT_ERROR);
            });
        });
    });
});
