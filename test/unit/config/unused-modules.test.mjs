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
 * Tests for unused-modules.mjs. Run with: npm run test:scripts
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ALLOWED_UNREACHABLE, ENTRY_POINTS, findRelativeImports, findUnreachableFiles, findUnusedModules }
    from './unused-modules.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

function check(files, entryPoints = ['index.js']) {
    return findUnreachableFiles({
        entryPoints,
        sourceFiles: Object.keys(files).filter((file) => file.startsWith('src/')),
        readFile: (file) => files[file],
        exists: (file) => Object.hasOwn(files, file)
    });
}

describe('findRelativeImports', () => {
    [
        { title: 'a default import', source: `import A from './a.js';`, expected: ['./a.js'] },
        {
            title: 'a named import over several lines',
            source: `import {\n  a,\n  b\n} from '../b.js';`,
            expected: ['../b.js']
        },
        { title: 'a side-effect import', source: `import './c.js';`, expected: ['./c.js'] },
        { title: 'a dynamic import', source: `const d = import('./d.js');`, expected: ['./d.js'] },
        {
            title: 'a re-export',
            source: `export * from './e.js';\nexport { f } from './f.js';`,
            expected: ['./e.js', './f.js']
        },
        { title: 'a package import', source: `import x from 'pkg';`, expected: [] },
        {
            title: 'a dynamic import with a comment inside',
            source: `import(/* webpackChunkName: 'a' */ './a.js');`,
            expected: ['./a.js']
        },
        {
            title: 'no import in comments',
            source: `// import A from './a.js';\n/* import B from './b.js'; */`,
            expected: []
        },
        {
            title: 'no import in strings',
            source: `const s = "import A from './a.js'";\nconst t = \`import('./b.js')\`;`,
            expected: []
        },
        { title: 'no dynamic import without a literal specifier', source: `import(name);`, expected: [] }
    ].forEach(({ title, source, expected }) => {
        it(`finds ${title}`, () => {
            assert.deepEqual(findRelativeImports(source), expected);
        });
    });
});

describe('findUnreachableFiles', () => {
    it('returns the files that no import chain from an entry point reaches', () => {
        const files = {
            'index.js': `import A from './src/a.js';`,
            'src/a.js': `import B from './b';`,
            'src/b.js': '',
            'src/dead.js': `import B from './b.js';`
        };

        assert.deepEqual(check(files), ['src/dead.js']);
    });

    it('resolves a directory import to its index.js', () => {
        const files = { 'index.js': `import M from './src/mod';`, 'src/mod/index.js': '' };

        assert.deepEqual(check(files), []);
    });

    it('follows import cycles without looping', () => {
        const files = {
            'index.js': `import A from './src/a.js';`,
            'src/a.js': `import B from './b.js';`,
            'src/b.js': `import A from './a.js';`
        };

        assert.deepEqual(check(files), []);
    });

    it('does not count a commented-out import', () => {
        const files = { 'index.js': `// import A from './src/a.js';`, 'src/a.js': '' };

        assert.deepEqual(check(files), ['src/a.js']);
    });

    it('ignores imports of files that do not exist', () => {
        const files = { 'index.js': `import A from './src/missing.js';`, 'src/a.js': '' };

        assert.deepEqual(check(files), ['src/a.js']);
    });
});

describe('the repository', () => {
    it('has an existing file for every entry point and allowed unreachable file', () => {
        const missing = [...ENTRY_POINTS, ...ALLOWED_UNREACHABLE]
            .filter((file) => !fs.existsSync(path.join(ROOT, file)));

        assert.deepEqual(missing, []);
    });

    it('has no module in src/ that no entry point reaches', () => {
        const unused = findUnusedModules(ROOT);

        assert.deepEqual(unused, [], `No entry point imports ${unused.join(', ')}. Remove these files, import them, ` +
            'or list them in ALLOWED_UNREACHABLE in test/unit/config/unused-modules.mjs with the reason');
    });
});
