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
 * ESLint rule: report `target[key] = source[key]` inside a loop over the keys of `target` (`for (key in target)` or
 * `Object.keys(target).forEach(key => ...)`). Such a loop copies `undefined` over every key that `source` lacks, so a
 * partial update wipes the rest of the target (#5308). Iterate the keys of `source` instead.
 */
const MESSAGE = 'This loop runs over the keys of {{target}}, so every key that {{source}} lacks is set to undefined. ' +
    'Iterate the keys of {{source}} instead.';

function loopVariable(node) {
    if (node.type === 'VariableDeclaration') {
        return node.declarations[0].id.type === 'Identifier' ? node.declarations[0].id.name : null;
    }
    return node.type === 'Identifier' ? node.name : null;
}

function isKeyedBy(node, key) {
    return node.type === 'MemberExpression' && node.computed &&
        node.property.type === 'Identifier' && node.property.name === key;
}

function isObjectKeysForEach(node) {
    const callee = node.callee;
    return callee.type === 'MemberExpression' && !callee.computed && callee.property.name === 'forEach' &&
        callee.object.type === 'CallExpression' && callee.object.arguments.length === 1 &&
        callee.object.callee.type === 'MemberExpression' && callee.object.callee.object.name === 'Object' &&
        callee.object.callee.property.name === 'keys';
}

export default {
    meta: {
        type: 'problem',
        docs: { description: 'Disallow copying from another object onto the keys of the object being iterated' },
        messages: { copyOntoIteratedKeys: MESSAGE },
        schema: []
    },
    create(context) {
        const text = (node) => context.sourceCode.getText(node);
        // One entry per enclosing loop over object keys: the text of the iterated object and the key variable
        const loops = [];

        function enterForEach(node) {
            const callback = node.arguments[0];
            const param = callback && callback.params && callback.params[0];
            loops.push(param && param.type === 'Identifier' ?
                { target: text(node.callee.object.arguments[0]), key: param.name } : null);
        }

        return {
            ForInStatement(node) {
                const key = loopVariable(node.left);
                loops.push(key ? { target: text(node.right), key } : null);
            },
            'ForInStatement:exit'() {
                loops.pop();
            },
            CallExpression(node) {
                if (isObjectKeysForEach(node)) {
                    enterForEach(node);
                }
            },
            'CallExpression:exit'(node) {
                if (isObjectKeysForEach(node)) {
                    loops.pop();
                }
            },
            AssignmentExpression(node) {
                if (node.operator !== '=') {
                    return;
                }
                for (const loop of loops) {
                    if (loop && isKeyedBy(node.left, loop.key) && isKeyedBy(node.right, loop.key) &&
                        text(node.left.object) === loop.target && text(node.right.object) !== loop.target) {
                        context.report({
                            node,
                            messageId: 'copyOntoIteratedKeys',
                            data: { target: loop.target, source: text(node.right.object) }
                        });
                    }
                }
            }
        };
    }
};
