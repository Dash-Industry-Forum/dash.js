import { describe, it, expect } from 'vite-plus/test';
import MssErrors from '../../../../src/mss/errors/MssErrors.js';

describe('MssErrors', () => {
    [
        { name: 'MSS_NO_TFRF', code: 200, message: 'Missing tfrf in live media segment' },
        { name: 'MSS_UNSUPPORTED_CODEC', code: 201, message: 'Unsupported codec' }
    ].forEach(({ name, code, message }) => {
        it(`defines code ${code} and its message for ${name}`, () => {
            expect(MssErrors[`${name}_CODE`]).toBe(code);
            expect(MssErrors[`${name}_MESSAGE`]).toBe(message);
        });
    });
});
