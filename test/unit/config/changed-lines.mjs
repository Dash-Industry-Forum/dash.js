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
 * Decides which changed source lines are executable and how often they ran, from the istanbul
 * coverage of one file. Used by coverage-summary.mjs for the changed-lines check.
 *
 * lcov.info lists a statement only on its first line, so a change to a later line of a multiline
 * statement would look like a change without executable code. This module works on the statement
 * spans of coverage-final.json instead.
 */
import * as acorn from 'acorn';
import { createInstrumenter } from '@vitest/istanbul-lib-instrument';

/**
 * @return {{start: number, end: number, hits: number, position: {start: object, end: object}}[]}
 */
function toStatements(fileCoverage) {
    return Object.entries(fileCoverage.statementMap).map(([id, { start, end }]) => ({
        start: start.line,
        end: end.line,
        hits: fileCoverage.s[id],
        position: { start, end }
    }));
}

/**
 * Default parameter values: istanbul counts each as a branch, how often the value was evaluated.
 *
 * @return {{start: number, end: number, hits: number}[]}
 */
function toDefaultValues(fileCoverage) {
    return Object.entries(fileCoverage.branchMap || {})
        .filter(([, { type }]) => type === 'default-arg')
        .map(([id, { locations }]) => ({
            start: locations[0].start.line,
            end: locations[0].end.line,
            hits: fileCoverage.b[id][0]
        }));
}

function isBefore(a, b) {
    return a.line < b.line || (a.line === b.line && a.column <= b.column);
}

/**
 * How often the module was loaded: the highest count of the statements outside every function.
 * Without such statements, any statement that ran means the module was loaded. undefined when the
 * file has no statement at all (for example a module that only exports an object of constants):
 * then nothing shows whether it was loaded.
 */
function getModuleLoadHits(fileCoverage, statements) {
    if (statements.length === 0) {
        return undefined;
    }
    const functions = Object.values(fileCoverage.fnMap).map(({ loc }) => loc);
    const topLevel = statements.filter(({ position }) => !functions.some((loc) =>
        isBefore(loc.start, position.start) && isBefore(position.end, loc.end)));
    const candidates = topLevel.length > 0 ? topLevel : statements;
    return Math.max(0, ...candidates.map((statement) => statement.hits));
}

// Tokens that do not make a line executable on their own
const CLOSING_TOKENS = new Set(['}', ')', ']', ';', ',']);
const FUNCTION_TYPES = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression']);

const WRAPPER_TYPES = new Set(['MethodDefinition', 'ExportNamedDeclaration', 'ExportDefaultDeclaration']);

/**
 * Where the code of a function starts: for a method or an exported function, at its key or 'export'.
 */
function getFunctionStart(node, parent) {
    const isWrapped = parent && (WRAPPER_TYPES.has(parent.type) ||
        (parent.type === 'Property' && (parent.method || parent.kind !== 'init')));
    return isWrapped ? parent.loc.start : node.loc.start;
}

/**
 * Lines of the parts that run only when their clause or function runs: catch, case, else and
 * finally, function headers and the later lines of their parameters. The count of the enclosing
 * statement would overstate them. A function counts as a header only when it starts its line: in
 * '.then(() => {' the call belongs to the enclosing statement.
 *
 * @param {Map<number, number>} firstCodeColumns - line -> column of its first code token
 */
function getHeaderLines(program, firstCodeColumns) {
    const lines = new Set();
    const visit = (node, parent) => {
        if (FUNCTION_TYPES.has(node.type)) {
            const start = getFunctionStart(node, parent);
            if (start.column <= firstCodeColumns.get(start.line)) {
                lines.add(start.line);
            }
            for (let line = start.line + 1; line <= node.body.loc.start.line; line++) {
                lines.add(line);
            }
        }
        if (node.type === 'CatchClause' || node.type === 'SwitchCase') {
            lines.add(node.loc.start.line);
        }
        if (node.type === 'IfStatement' && node.alternate) {
            lines.add(node.alternate.loc.start.line);
        }
        if (node.type === 'TryStatement' && node.finalizer) {
            lines.add(node.finalizer.loc.start.line);
        }
        Object.values(node).forEach((value) => {
            (Array.isArray(value) ? value : [value])
                .filter((child) => child && typeof child.type === 'string')
                .forEach((child) => visit(child, node));
        });
    };
    visit(program, null);
    return lines;
}

/**
 * codeLines: line numbers (1-based) that carry code, that is a token other than closing brackets,
 * ';' or ','. Blank lines and comments carry no token. acorn tokenizes strings, template literals and
 * regular expressions, so comment markers inside them are not mistaken for comments.
 *
 * moduleLoadLines: lines of an 'export default <expression>'. istanbul does not instrument this
 * expression; it runs once when the module is loaded.
 *
 * headerLines: see getHeaderLines.
 */
function analyzeSource(source) {
    const codeLines = new Set();
    const firstCodeColumns = new Map();
    const program = acorn.parse(source, {
        ecmaVersion: 'latest',
        sourceType: 'module',
        locations: true,
        onToken: (token) => {
            // acorn also passes the end of the file, which sits on the last line without a trailing newline
            if (CLOSING_TOKENS.has(token.type.label) || token.type.label === 'eof') {
                return;
            }
            if (!firstCodeColumns.has(token.loc.start.line)) {
                firstCodeColumns.set(token.loc.start.line, token.loc.start.column);
            }
            for (let line = token.loc.start.line; line <= token.loc.end.line; line++) {
                codeLines.add(line);
            }
        }
    });

    const moduleLoadLines = new Set();
    program.body
        .filter((node) => node.type === 'ExportDefaultDeclaration' &&
            node.declaration.type !== 'FunctionDeclaration' && node.declaration.type !== 'ClassDeclaration')
        .forEach((node) => {
            for (let line = node.loc.start.line; line <= node.loc.end.line; line++) {
                moduleLoadLines.add(line);
            }
        });
    return { codeLines, moduleLoadLines, headerLines: getHeaderLines(program, firstCodeColumns) };
}

/**
 * Hit count of a source line, or undefined when the line has no executable code. A line on which a
 * statement starts gets the highest count of these statements, like lcov. A line with a default
 * parameter value gets the highest count of these values. Otherwise a clause or function header is
 * left out. Any other line with code gets the count of the innermost statement it is part of. A line
 * of an 'export default <expression>' that no statement covers gets the module load count.
 */
function getLineHits({ statements, defaultValues }, line, { codeLines, moduleLoadLines, headerLines }, moduleLoadHits) {
    const starting = statements.filter((statement) => statement.start === line);
    if (starting.length > 0) {
        return Math.max(...starting.map((statement) => statement.hits));
    }
    if (!codeLines.has(line)) {
        return undefined;
    }
    const values = defaultValues.filter((value) => value.start <= line && value.end >= line);
    if (values.length > 0) {
        return Math.max(...values.map((value) => value.hits));
    }
    if (headerLines.has(line)) {
        return undefined;
    }
    const innermost = statements
        .filter((statement) => statement.start < line && statement.end >= line)
        .sort((a, b) => (a.end - a.start) - (b.end - b.start))[0];
    if (innermost) {
        return innermost.hits;
    }
    return moduleLoadLines.has(line) ? moduleLoadHits : undefined;
}

/**
 * @param {object} fileCoverage - one file's entry of coverage-final.json
 * @param {string} source - the file's source text
 * @param {number[]} changedLines - 1-based line numbers
 * @return {Map<number, number>} changed executable line -> hit count; lines without executable code are left out
 */
export function getChangedLineHits(fileCoverage, source, changedLines) {
    const statements = toStatements(fileCoverage);
    const counts = { statements, defaultValues: toDefaultValues(fileCoverage) };
    const analysis = analyzeSource(source);
    const moduleLoadHits = getModuleLoadHits(fileCoverage, statements);
    const hits = new Map();
    changedLines.forEach((line) => {
        const count = getLineHits(counts, line, analysis, moduleLoadHits);
        if (count !== undefined) {
            hits.set(line, count);
        }
    });
    return hits;
}

/**
 * Whether istanbul finds a statement in the source, with the options @vitest/coverage-istanbul uses.
 * A file without one is left out of the coverage report; a file with one must be in it.
 *
 * @param {string} source - the file's source text
 * @return {boolean}
 */
export function hasExecutableCode(source) {
    const instrumenter = createInstrumenter({ esModules: true, produceSourceMap: false, compact: false });
    instrumenter.instrumentSync(source, 'source.js');
    return Object.keys(instrumenter.lastFileCoverage().statementMap).length > 0;
}
