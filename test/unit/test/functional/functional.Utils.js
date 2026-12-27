import { describe, it, afterEach, expect, vi } from 'vite-plus/test';
import Utils from '../../../functional/src/Utils.js';

describe('Functional Utils', () => {
    const testcase = 'playback/play';

    // The functional tests run in Karma, which provides the testvectors on window.__karma__
    function getSelectedTestvectors(testvector, options) {
        vi.stubGlobal('__karma__', { config: { testvectors: [testvector] } });
        return Utils.getTestvectorsForTestcase(testcase, options);
    }

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    describe('getTestvectorsForTestcase', () => {
        it('selects a testvector without testfile filters', () => {
            const testvector = { name: 'unfiltered' };

            const selected = getSelectedTestvectors(testvector);

            expect(selected).toEqual([testvector]);
        });

        [
            { name: 'an exact inclusion', includedTestfiles: [testcase] },
            { name: 'a category inclusion', includedTestfiles: ['playback/*'] },
            { name: 'the "all" inclusion', includedTestfiles: ['all'] }
        ].forEach(({ name, includedTestfiles }) => {
            it(`selects a testvector with ${name}`, () => {
                const selected = getSelectedTestvectors({ includedTestfiles });

                expect(selected).toHaveLength(1);
            });
        });

        it('does not select a testvector when only another category is included', () => {
            const selected = getSelectedTestvectors({ includedTestfiles: ['text/*'] });

            expect(selected).toHaveLength(0);
        });

        [
            { name: 'missing', testvector: { excludedTestfiles: ['playback/seek'] } },
            { name: 'empty', testvector: { includedTestfiles: [], excludedTestfiles: ['playback/seek'] } }
        ].forEach(({ name, testvector }) => {
            it(`selects a testvector when the inclusion list is ${name} and another testcase is excluded`, () => {
                const selected = getSelectedTestvectors(testvector);

                expect(selected).toHaveLength(1);
            });
        });

        it('does not select a testvector when the inclusion list is missing and the testcase is excluded', () => {
            const selected = getSelectedTestvectors({ excludedTestfiles: [testcase] });

            expect(selected).toHaveLength(0);
        });

        it('does not select a testvector when the testcase is both included and excluded', () => {
            const testvector = {
                includedTestfiles: ['all', testcase, 'playback/*'],
                excludedTestfiles: [testcase]
            };

            const selected = getSelectedTestvectors(testvector);

            expect(selected).toHaveLength(0);
        });

        describe('with requireExplicitInclusion', () => {
            const options = { requireExplicitInclusion: true };

            it('selects a testvector that includes the testcase by name', () => {
                const selected = getSelectedTestvectors({ includedTestfiles: [testcase] }, options);

                expect(selected).toHaveLength(1);
            });

            [
                { name: 'has no testfile filters', testvector: {} },
                { name: 'only excludes another testcase', testvector: { excludedTestfiles: ['playback/seek'] } },
                { name: 'includes "all"', testvector: { includedTestfiles: ['all'] } },
                { name: 'includes the category', testvector: { includedTestfiles: ['playback/*'] } }
            ].forEach(({ name, testvector }) => {
                it(`does not select a testvector that ${name}`, () => {
                    const selected = getSelectedTestvectors(testvector, options);

                    expect(selected).toHaveLength(0);
                });
            });

            it('does not select a testvector that includes and excludes the testcase by name', () => {
                const testvector = { includedTestfiles: [testcase], excludedTestfiles: [testcase] };

                const selected = getSelectedTestvectors(testvector, options);

                expect(selected).toHaveLength(0);
            });
        });
    });
});
