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
 * Finds a fatal error that is raised and followed by an unconditional reset in the same block:
 *     errHandler.error(...);
 *     reset();
 * errHandler.error notifies the ERROR listeners of the application synchronously. A listener may reset the player and
 * attach another source, e.g. a fallback, and the reset afterwards then tears down that new session. Raise such an
 * error through a helper that resets only if the failed session is still the current one, as
 * StreamController._raiseFatalErrorAndReset does.
 * error-then-reset.test.mjs runs the check on the repository, so npm run test:scripts fails for a new one.
 */
import { parse } from 'acorn';
import fs from 'node:fs';
import path from 'node:path';

function isCallStatement(statement, isCallee) {
    return statement?.type === 'ExpressionStatement' &&
        statement.expression.type === 'CallExpression' &&
        isCallee(statement.expression.callee);
}

// errHandler.error(...) or this.errHandler.error(...), config.errHandler.error(...) and the like
function isErrorHandlerError(callee) {
    if (callee.type !== 'MemberExpression' || callee.property.name !== 'error') {
        return false;
    }
    const object = callee.object;
    const name = object.type === 'Identifier' ? object.name : object.property?.name;
    return name === 'errHandler';
}

function isReset(callee) {
    return callee.type === 'Identifier' && callee.name === 'reset';
}

function collectErrorThenReset(node, lines) {
    if (Array.isArray(node.body)) {
        node.body.forEach((statement, i) => {
            if (isCallStatement(statement, isErrorHandlerError) &&
                node.body.slice(i + 1).some((next) => isCallStatement(next, isReset))) {
                lines.push(statement.loc.start.line);
            }
        });
    }
    for (const value of Object.values(node)) {
        for (const child of Array.isArray(value) ? value : [value]) {
            if (typeof child?.type === 'string') {
                collectErrorThenReset(child, lines);
            }
        }
    }
    return lines;
}

/**
 * @param {string} source - JavaScript module source text
 * @return {number[]} the lines of the errHandler.error calls that a reset() call follows in the same block
 */
export function findErrorThenReset(source) {
    const program = parse(source, { ecmaVersion: 'latest', sourceType: 'module', locations: true });
    return collectErrorThenReset(program, []).sort((a, b) => a - b);
}

/**
 * @param {string} root - absolute path of the repository root
 * @return {string[]} the places under src/ as file:line
 */
export function findErrorThenResetInRepository(root) {
    return fs.readdirSync(path.join(root, 'src'), { recursive: true })
        .filter((file) => file.endsWith('.js'))
        .map((file) => path.posix.join('src', file.split(path.sep).join('/')))
        .sort()
        .flatMap((file) => {
            return findErrorThenReset(fs.readFileSync(path.join(root, file), 'utf8')).map((line) => `${file}:${line}`);
        });
}
