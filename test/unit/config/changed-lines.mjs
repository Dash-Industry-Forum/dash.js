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

/**
 * @return {{start: number, end: number, hits: number}[]}
 */
function toStatements(fileCoverage) {
    return Object.entries(fileCoverage.statementMap).map(([id, { start, end }]) => ({
        start: start.line,
        end: end.line,
        hits: fileCoverage.s[id]
    }));
}

// Tokens that do not make a line executable on their own
const CLOSING_TOKENS = new Set(['}', ')', ']', ';', ',']);

/**
 * Line numbers (1-based) that carry code: a token other than closing brackets, ';' or ','.
 * Blank lines and comments carry no token. acorn tokenizes strings, template literals and regular
 * expressions, so comment markers inside them are not mistaken for comments.
 */
function getCodeLines(source) {
    const result = new Set();
    acorn.parse(source, {
        ecmaVersion: 'latest',
        sourceType: 'module',
        locations: true,
        onToken: (token) => {
            if (CLOSING_TOKENS.has(token.type.label)) {
                return;
            }
            for (let line = token.loc.start.line; line <= token.loc.end.line; line++) {
                result.add(line);
            }
        }
    });
    return result;
}

/**
 * Hit count of a source line, or undefined when the line has no executable code. A line on which a
 * statement starts gets the highest count of these statements, like lcov. Any other line with code
 * gets the count of the innermost statement it is part of.
 */
function getLineHits(statements, line, codeLines) {
    const starting = statements.filter((statement) => statement.start === line);
    if (starting.length > 0) {
        return Math.max(...starting.map((statement) => statement.hits));
    }
    if (!codeLines.has(line)) {
        return undefined;
    }
    const innermost = statements
        .filter((statement) => statement.start < line && statement.end >= line)
        .sort((a, b) => (a.end - a.start) - (b.end - b.start))[0];
    return innermost ? innermost.hits : undefined;
}

/**
 * @param {object} fileCoverage - one file's entry of coverage-final.json
 * @param {string} source - the file's source text
 * @param {number[]} changedLines - 1-based line numbers
 * @return {Map<number, number>} changed executable line -> hit count; lines without executable code are left out
 */
export function getChangedLineHits(fileCoverage, source, changedLines) {
    const statements = toStatements(fileCoverage);
    const codeLines = getCodeLines(source);
    const hits = new Map();
    changedLines.forEach((line) => {
        const count = getLineHits(statements, line, codeLines);
        if (count !== undefined) {
            hits.set(line, count);
        }
    });
    return hits;
}
