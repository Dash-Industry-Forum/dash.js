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
 * Tests for changed-lines.mjs. Run with: npm run test:scripts
 *
 * The coverage objects come from the same instrumenter and options that @vitest/coverage-istanbul
 * uses, so the tests see the statement spans that CI sees. Only the hit counts are set by hand.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createInstrumenter } from '@vitest/istanbul-lib-instrument';
import { getChangedLineHits, hasExecutableCode } from './changed-lines.mjs';

/**
 * @param {string[]} lines - the source, one entry per line
 * @param {(startLine: number) => number} hitsByStartLine - hit count of a statement or branch, by the line it starts on
 * @param {(bodyStartLine: number) => number} callsByBodyStartLine - call count of a function, by the line its body
 *   starts on
 */
function coverageFor(lines, hitsByStartLine = () => 1, callsByBodyStartLine = hitsByStartLine) {
    const instrumenter = createInstrumenter({ esModules: true, produceSourceMap: false, compact: false });
    instrumenter.instrumentSync(lines.join('\n'), '/src/Example.js');
    const fileCoverage = instrumenter.lastFileCoverage();
    Object.entries(fileCoverage.statementMap).forEach(([id, { start }]) => {
        fileCoverage.s[id] = hitsByStartLine(start.line);
    });
    Object.entries(fileCoverage.branchMap).forEach(([id, { locations }]) => {
        fileCoverage.b[id] = locations.map(({ start }) => hitsByStartLine(start.line));
    });
    Object.entries(fileCoverage.fnMap).forEach(([id, { loc }]) => {
        fileCoverage.f[id] = callsByBodyStartLine(loc.start.line);
    });
    return fileCoverage;
}

function hitsFor(lines, changedLines, hitsByStartLine, callsByBodyStartLine) {
    const fileCoverage = coverageFor(lines, hitsByStartLine, callsByBodyStartLine);
    return getChangedLineHits(fileCoverage, lines.join('\n'), changedLines);
}

describe('getChangedLineHits', () => {
    describe('lines on which a statement starts', () => {
        const lines = [
            'function run(a) {',
            '    const b = a + 1;',
            '    return b;',
            '}'
        ];

        it('returns the hit count of the statement', () => {
            assert.deepEqual(hitsFor(lines, [2, 3], (line) => (line === 2 ? 4 : 0)), new Map([[2, 4], [3, 0]]));
        });
    });

    describe('later lines of a multiline statement', () => {
        const lines = [
            'function run(type, settings) {',
            '    if (!type ||',
            '        !settings.enabled) {',
            '        return;',
            '    }',
            '    notify(type,',
            '        {',
            '            mediaType: type',
            '        });',
            '}'
        ];

        it('returns 0 for a line of a statement that never ran', () => {
            assert.deepEqual(hitsFor(lines, [3], () => 0), new Map([[3, 0]]));
        });

        it('returns the hit count of the statement for a line of a statement that ran', () => {
            assert.deepEqual(hitsFor(lines, [8], () => 7), new Map([[8, 7]]));
        });

        it('returns the hit count of the innermost statement', () => {
            assert.deepEqual(hitsFor(lines, [3], (line) => (line === 2 ? 5 : 0)), new Map([[3, 5]]));
        });
    });

    describe('lines without executable code', () => {
        const lines = [
            'function run(a) {',
            '    notify(a,',
            '',
            '        // a line comment',
            '        /* a block comment',
            '           without a leading star */',
            '        a',
            '    );',
            '}'
        ];

        it('leaves out blank lines, comments and lines with only closing brackets', () => {
            assert.deepEqual(hitsFor(lines, [3, 4, 5, 6, 8, 9]), new Map());
        });

        it('leaves out a function declaration line, which has no statement', () => {
            assert.deepEqual(hitsFor(lines, [1]), new Map());
        });

        it('keeps the code line between them', () => {
            assert.deepEqual(hitsFor(lines, [7], () => 2), new Map([[7, 2]]));
        });
    });

    describe('clause and function headers', () => {
        // These lines run only when their clause or function runs, so the count of the enclosing
        // statement would overstate them. lcov left them out as well.
        const lines = [
            'function run(load, type) {',
            '    try {',
            '        load();',
            '    } catch (e) {',
            '        report(e);',
            '    } finally {',
            '        done();',
            '    }',
            '    if (type) {',
            '        start();',
            '    } else {',
            '        stop();',
            '    }',
            '    switch (type) {',
            '        case 2:',
            '            start();',
            '            break;',
            '    }',
            '    load(() => {',
            '        start();',
            '    }, (err) => {',
            '        report(err);',
            '    });',
            '}'
        ];

        [
            { header: '} catch (e) {', line: 4 },
            { header: '} finally {', line: 6 },
            { header: '} else {', line: 11 },
            { header: 'case 2:', line: 15 },
            { header: '}, (err) => {', line: 21 }
        ].forEach(({ header, line }) => {
            it(`leaves out ${header}`, () => {
                assert.deepEqual(hitsFor(lines, [line]), new Map());
            });
        });
    });

    describe('default parameter values', () => {
        // istanbul counts a default value as a branch: how often it was evaluated
        const lines = [
            'function run(a, value = create()) {',
            '    return a;',
            '}',
            'function load(a,',
            '    value = create()) {',
            '    return a;',
            '}'
        ];

        it('returns the count of the default value on a function header', () => {
            assert.deepEqual(hitsFor(lines, [1], () => 0), new Map([[1, 0]]));
        });

        it('returns the count of the default value on a later line of the parameters', () => {
            assert.deepEqual(hitsFor(lines, [5], (line) => (line === 5 ? 0 : 3)), new Map([[5, 0]]));
        });
    });

    describe('a default value with a function body', () => {
        const lines = [
            'function run(a,',
            '    callback = () => {',
            '        notify(a,',
            '            a);',
            '    }) {',
            '    return callback;',
            '}'
        ];

        it('returns the count of the innermost statement for a line of the body', () => {
            assert.deepEqual(hitsFor(lines, [4], (line) => (line === 2 ? 3 : 0)), new Map([[4, 0]]));
        });

        it('returns the count of the default value for its first line', () => {
            assert.deepEqual(hitsFor(lines, [2], (line) => (line === 2 ? 3 : 0)), new Map([[2, 3]]));
        });
    });

    describe('later lines of the parameters', () => {
        const lines = [
            'const api = make({',
            '    run({',
            '        type,',
            '        settings }) {',
            '        return type;',
            '    }',
            '});'
        ];

        it('returns the call count of the function, not the count of the enclosing statement', () => {
            assert.deepEqual(hitsFor(lines, [3, 4], (line) => (line === 1 ? 7 : 0), () => 0),
                new Map([[3, 0], [4, 0]]));
        });

        it('leaves out the function header', () => {
            assert.deepEqual(hitsFor(lines, [2]), new Map());
        });
    });

    describe('lines of a function body without a statement of their own', () => {
        // istanbul instruments only the initializer of a destructuring declaration
        const lines = [
            'load((response) => {',
            '    const {',
            '        status,',
            '        body',
            '    } = response;',
            '    use(status, body);',
            '});'
        ];

        it('returns the call count of the function, not the count of the enclosing statement', () => {
            assert.deepEqual(hitsFor(lines, [2, 3, 4], (line) => (line === 1 ? 1 : 0), () => 0),
                new Map([[2, 0], [3, 0], [4, 0]]));
        });

        it('returns the call count of a function that ran', () => {
            assert.deepEqual(hitsFor(lines, [3], () => 0, () => 2), new Map([[3, 2]]));
        });
    });

    describe('functions that do not start their line', () => {
        const lines = [
            'function run(promise) {',
            '    promise',
            '        .then(() => {',
            '            start();',
            '        })',
            '        .catch((e) => {',
            '            report(e);',
            '        });',
            '}'
        ];

        it('returns the count of the statement around them', () => {
            assert.deepEqual(hitsFor(lines, [3, 6], (line) => (line === 2 ? 4 : 0)), new Map([[3, 4], [6, 4]]));
        });
    });

    describe('export default with an expression', () => {
        // istanbul does not instrument this expression; it runs once when the module is loaded
        const lines = [
            'function Example() {',
            '    return 1;',
            '}',
            'Example.__dashjs_factory_name = \'Example\';',
            'export default FactoryMaker.getClassFactory(',
            '    Example);'
        ];

        it('returns 0 when the module was never loaded', () => {
            assert.deepEqual(hitsFor(lines, [5, 6], () => 0), new Map([[5, 0], [6, 0]]));
        });

        it('returns the hit count of the top-level statements when the module was loaded', () => {
            assert.deepEqual(hitsFor(lines, [5, 6], (line) => (line === 4 ? 3 : 0)), new Map([[5, 3], [6, 3]]));
        });

        it('falls back to the other statements when the file has no top-level statement', () => {
            const withoutTopLevel = ['function Example() {', '    return 1;', '}', 'export default make(Example);'];

            assert.deepEqual(hitsFor(withoutTopLevel, [4], () => 2), new Map([[4, 2]]));
        });

        it('uses the count of the own statement for a line inside a function in the expression', () => {
            const withFunction = [
                'function Example() {}',
                'Example.name = 1;',
                'export default make(() => {',
                '    run(a,',
                '        b);',
                '});'
            ];

            assert.deepEqual(hitsFor(withFunction, [5], (line) => (line === 2 ? 5 : 0)), new Map([[5, 0]]));
        });

        it('leaves out the lines when the file has no statement that shows whether it was loaded', () => {
            const constantsOnly = ['export default {', '    STREAM: \'stream\',', '    TEXT: \'text\'', '};'];

            assert.deepEqual(hitsFor(constantsOnly, [2, 3]), new Map());
        });

        it('leaves out export default of a function declaration', () => {
            const declaration = ['export default function run() {', '    return 1;', '}'];

            assert.deepEqual(hitsFor(declaration, [1]), new Map());
        });
    });

    describe('the last line of a file without a trailing newline', () => {
        it('leaves out a line with only closing brackets', () => {
            const lines = ['export default make({', '    run() {', '        return 1;', '    }', '})'];

            assert.deepEqual(hitsFor(lines, [5], () => 0), new Map());
        });
    });

    describe('comment markers inside literals', () => {
        [
            { name: 'a string', literal: '\'*/*\'' },
            { name: 'a regular expression', literal: '/[/*]/' },
            { name: 'a template literal', literal: '`/*`' }
        ].forEach(({ name, literal }) => {
            it(`does not treat /* in ${name} as the start of a comment`, () => {
                const lines = [
                    'function run(request) {',
                    `    request.accept = ${literal};`,
                    '    notify(request,',
                    '        request.url);',
                    '}'
                ];

                assert.deepEqual(hitsFor(lines, [4], () => 0), new Map([[4, 0]]));
            });
        });
    });
});

describe('hasExecutableCode', () => {
    [
        { name: 'a module of constants', source: 'export default {\n    STREAM: \'stream\'\n};' },
        { name: 'a module of JSDoc only', source: '/**\n * @typedef {object} Token\n */' }
    ].forEach(({ name, source }) => {
        it(`returns false for ${name}`, () => {
            assert.equal(hasExecutableCode(source), false);
        });
    });

    it('returns true for a module with a statement', () => {
        assert.equal(hasExecutableCode('function run() {\n    return 1;\n}\nexport default run;'), true);
    });
});
