/**
 * The copyright in this software is being made available under the BSD License,
 * included below. This software may be subject to other third party and contributor
 * rights, including patent rights, and no such rights are granted under this license.
 *
 * Copyright (c) 2013, Dash Industry Forum.
 * All rights reserved.
 *
 * Redistribution and use in source and binary forms, with or without modification,
 * are permitted provided that the following conditions are met:
 *  * Redistributions of source code must retain the above copyright notice, this
 *  list of conditions and the following disclaimer.
 *  * Redistributions in binary form must reproduce the above copyright notice,
 *  this list of conditions and the following disclaimer in the documentation and/or
 *  other materials provided with the distribution.
 *  * Neither the name of Dash Industry Forum nor the names of its
 *  contributors may be used to endorse or promote products derived from this software
 *  without specific prior written permission.
 *
 *  THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS AS IS AND ANY
 *  EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED
 *  WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED.
 *  IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT,
 *  INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT
 *  NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR
 *  PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY,
 *  WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE)
 *  ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE
 *  POSSIBILITY OF SUCH DAMAGE.
 */

/**
 * Tests for error-then-reset.mjs. Run with: npm run test:scripts
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findErrorThenReset, findErrorThenResetInRepository } from './error-then-reset.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

describe('findErrorThenReset', () => {
    [
        {
            title: 'a reset() right after errHandler.error',
            source: `function f() {\n    errHandler.error(e);\n    reset();\n}`,
            expected: [2]
        },
        {
            title: 'a reset() later in the same block',
            source: `function f() {\n    errHandler.error(e);\n    logger.fatal(e);\n    reset();\n}`,
            expected: [2]
        },
        {
            title: 'an error of a configured errHandler',
            source: `function f() {\n    config.errHandler.error(e);\n    reset();\n}`,
            expected: [2]
        },
        {
            title: 'a nested block',
            source: `function f() {\n    if (a) {\n        errHandler.error(e);\n        reset();\n    }\n}`,
            expected: [3]
        }
    ].forEach(({ title, source, expected }) => {
        it(`finds ${title}`, () => {
            assert.deepEqual(findErrorThenReset(source), expected);
        });
    });

    [
        {
            title: 'a reset() guarded by a condition',
            source: `function f() {\n    const id = sessionId;\n    errHandler.error(e);\n    if (id === sessionId) {\n        reset();\n    }\n}`
        },
        { title: 'a reset() before errHandler.error', source: `function f() {\n    reset();\n    errHandler.error(e);\n}` },
        { title: 'a reset() of another object', source: `function f() {\n    errHandler.error(e);\n    stream.reset();\n}` },
        { title: 'a reset() in another function', source: `function f() {\n    errHandler.error(e);\n}\nfunction g() {\n    reset();\n}` },
        { title: 'an error of another object', source: `function f() {\n    logger.error(e);\n    reset();\n}` }
    ].forEach(({ title, source }) => {
        it(`does not find ${title}`, () => {
            assert.deepEqual(findErrorThenReset(source), []);
        });
    });
});

describe('the repository', () => {
    it('has no errHandler.error that an unconditional reset() follows', () => {
        assert.deepEqual(findErrorThenResetInRepository(ROOT), []);
    });
});
