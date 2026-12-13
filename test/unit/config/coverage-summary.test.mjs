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
 * Tests for the command line of coverage-summary.mjs: arguments, and the --min-changed check failing
 * whenever the coverage of the changed lines cannot be computed. Run with: npm run test:scripts
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'coverage-summary.mjs');
const SUMMARY = { total: Object.fromEntries(['lines', 'statements', 'functions', 'branches']
    .map((metric) => [metric, { total: 10, covered: 5, skipped: 0, pct: 50 }])) };

function runSummary(args, { coverageBase = 'HEAD' } = {}) {
    const env = { ...process.env, COVERAGE_BASE: coverageBase };
    // The script appends to the job summary when this is set; keep test output out of it
    delete env.GITHUB_STEP_SUMMARY;
    return spawnSync(process.execPath, [SCRIPT, ...args], { env, encoding: 'utf8' });
}

describe('coverage-summary.mjs', () => {
    let tempDir;
    let reportDir;

    function writeReport(dir, { summary = JSON.stringify(SUMMARY), final = '{}' } = {}) {
        const target = path.join(tempDir, dir);
        mkdirSync(target, { recursive: true });
        writeFileSync(path.join(target, 'coverage-summary.json'), summary);
        writeFileSync(path.join(target, 'coverage-final.json'), final);
        return target;
    }

    before(() => {
        tempDir = mkdtempSync(path.join(tmpdir(), 'coverage-summary-'));
        reportDir = writeReport('report');
    });

    after(() => {
        rmSync(tempDir, { recursive: true, force: true });
    });

    describe('arguments', () => {
        [
            ['--min-changed='],
            ['--min-changed'],
            ['--min-changed=abc'],
            ['--min-changed=101'],
            ['--min-changed=-5'],
            ['--min-changed=80', '--typo'],
            ['--min-changed=80', 'one', 'two']
        ].forEach((args) => {
            it(`exits with code 2 for ${args.join(' ')}`, () => {
                assert.equal(runSummary(args).status, 2);
            });
        });

        it('accepts the threshold after a space', () => {
            assert.equal(runSummary(['--min-changed', '80', reportDir]).status, 0);
        });
    });

    describe('with --min-changed', () => {
        it('passes when no source line changed', () => {
            const result = runSummary(['--min-changed=80', reportDir]);

            assert.equal(result.status, 0);
            assert.match(result.stdout, /No executable lines changed/);
        });

        it('fails when no coverage report exists', () => {
            const result = runSummary(['--min-changed=80', path.join(tempDir, 'missing')]);

            assert.equal(result.status, 1);
            assert.match(result.stderr, /no coverage report found/);
        });

        it('fails when the coverage summary cannot be read', () => {
            const result = runSummary(['--min-changed=80', writeReport('malformed', { summary: '{broken' })]);

            assert.equal(result.status, 1);
            assert.match(result.stderr, /failed to create the coverage summary/);
        });

        it('fails when the base ref does not exist', () => {
            const result = runSummary(['--min-changed=80', reportDir], { coverageBase: 'no-such-ref' });

            assert.equal(result.status, 1);
            assert.match(result.stderr, /coverage of changed lines is unavailable/);
        });
    });

    describe('without --min-changed', () => {
        it('exits with code 0 even when no coverage report exists', () => {
            assert.equal(runSummary([path.join(tempDir, 'missing')]).status, 0);
        });
    });
});
