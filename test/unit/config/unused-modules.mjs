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


/**
 * Finds source files that no bundle entry point reaches through its imports. Such a file is dead code that tests,
 * lint and the build all accept, as AastLowLatencyThroughputModel was for two years (#5294).
 * unused-modules.test.mjs runs the check on the repository, so npm run test:scripts fails for a new one.
 */
import { parse } from 'acorn';
import fs from 'node:fs';
import path from 'node:path';

// The entries of build/webpack/common/webpack.common.base.cjs. Paths relative to the repository root.
export const ENTRY_POINTS = [
    'index.js',
    'index_mediaplayerOnly.js',
    'src/mss/index.js',
    'src/offline/index.js',
    'src/streaming/protection/Protection.js',
    'src/streaming/metrics/MetricsReporting.js'
];

// Files that no import reaches on purpose, each with the reason. Paths relative to the repository root.
export const ALLOWED_UNREACHABLE = [
    // JSDoc-only descriptions of interfaces that other modules implement; nothing to import
    'src/core/Logger.js',
    'src/streaming/FragmentSink.js',
    'src/streaming/protection/drm/KeySystem.js',
    'src/streaming/protection/models/ProtectionModel.js',
    'src/streaming/protection/servers/LicenseServer.js',
    'src/streaming/protection/vo/SessionToken.js',
    // Documents the format of the protection data that apps pass in; never imported
    'src/streaming/protection/vo/ProtectionData.js',
    // No importer since af830a501; DRM code, so its removal is decided separately
    'src/streaming/protection/vo/LicenseRequestComplete.js'
];

const IMPORT_NODE_TYPES = ['ImportDeclaration', 'ExportNamedDeclaration', 'ExportAllDeclaration', 'ImportExpression'];

function collectImportSources(node, sources) {
    if (IMPORT_NODE_TYPES.includes(node.type) && node.source?.type === 'Literal') {
        sources.push(node.source.value);
    }
    for (const value of Object.values(node)) {
        for (const child of Array.isArray(value) ? value : [value]) {
            if (typeof child?.type === 'string') {
                collectImportSources(child, sources);
            }
        }
    }
    return sources;
}

/**
 * Parses the source, so imports in comments and strings do not count and comments inside an import do not hide it.
 * Dynamic imports count only with a string literal as the specifier.
 * @param {string} source - JavaScript module source text
 * @return {string[]} the relative module specifiers it imports or re-exports
 */
export function findRelativeImports(source) {
    const program = parse(source, { ecmaVersion: 'latest', sourceType: 'module' });
    return collectImportSources(program, [])
        .filter((specifier) => typeof specifier === 'string' && specifier.startsWith('.'));
}

/**
 * @param {object} options
 * @param {string[]} options.entryPoints - paths relative to the repository root
 * @param {string[]} options.sourceFiles - all files to check, relative to the repository root
 * @param {function(string): string} options.readFile - reads a file by its path relative to the repository root
 * @param {function(string): boolean} options.exists - tells whether a path relative to the repository root is a file
 * @return {string[]} the source files that no entry point reaches, sorted
 */
export function findUnreachableFiles({ entryPoints, sourceFiles, readFile, exists }) {
    const reached = new Set();
    const pending = [...entryPoints];

    while (pending.length > 0) {
        const file = pending.pop();
        if (reached.has(file)) {
            continue;
        }
        reached.add(file);
        for (const specifier of findRelativeImports(readFile(file))) {
            const target = path.posix.normalize(path.posix.join(path.posix.dirname(file), specifier));
            const resolved = [target, `${target}.js`, `${target}/index.js`].find(exists);
            if (resolved) {
                pending.push(resolved);
            }
        }
    }

    return sourceFiles.filter((file) => !reached.has(file)).sort();
}

/**
 * @param {string} root - absolute path of the repository root
 * @return {string[]} the files under src/ that no entry point reaches and that are not allowed to be unreachable
 */
export function findUnusedModules(root) {
    const sourceFiles = fs.readdirSync(path.join(root, 'src'), { recursive: true })
        .filter((file) => file.endsWith('.js'))
        .map((file) => path.posix.join('src', file.split(path.sep).join('/')));

    return findUnreachableFiles({
        entryPoints: ENTRY_POINTS,
        sourceFiles,
        readFile: (file) => fs.readFileSync(path.join(root, file), 'utf8'),
        exists: (file) => fs.statSync(path.join(root, file), { throwIfNoEntry: false })?.isFile() ?? false
    }).filter((file) => !ALLOWED_UNREACHABLE.includes(file));
}
