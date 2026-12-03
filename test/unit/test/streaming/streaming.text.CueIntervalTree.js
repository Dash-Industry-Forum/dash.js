import { describe, it, expect } from 'vite-plus/test';
import { CueIntervalTree } from '../../../../src/streaming/text/CueIntervalTree.js';

describe('CueIntervalTree', () => {
    // Initial tree structure for these cues:
    //        ┌─[6-8] Fourth cue
    //    ┌─[4-6] Third cue
    // ─[2-4] Second cue
    //    └─[0-2] First cue
    const FOUR_CUES = [
        { startTime: 0, endTime: 2, text: 'First cue' },
        { startTime: 2, endTime: 4, text: 'Second cue' },
        { startTime: 4, endTime: 6, text: 'Third cue' },
        { startTime: 6, endTime: 8, text: 'Fourth cue' }
    ];

    function createUnderTest(cues = []) {
        const tree = new CueIntervalTree();
        cues.forEach(cue => tree.addCue({ ...cue }));
        return tree;
    }

    function textsOf(cues) {
        return cues.map(c => c.text).sort();
    }

    function makeHtmlCueElement(text, cssText) {
        const element = document.createElement('div');
        element.style.cssText = cssText;
        element.textContent = text;
        return element;
    }

    describe('constructor', () => {
        it('creates an empty tree', () => {
            const tree = createUnderTest();

            expect(tree.getSize()).toBe(0);
            expect(tree.getAllCues()).toEqual([]);
        });
    });

    describe('addCue', () => {
        it('adds a single cue', () => {
            const tree = createUnderTest();
            const cue = { startTime: 0, endTime: 2, text: 'Test cue' };

            tree.addCue(cue);

            expect(tree.getSize()).toBe(1);
            const allCues = tree.getAllCues();
            expect(allCues).toHaveLength(1);
            expect(allCues[0]).toBe(cue);
        });

        [
            { order: 'in order', starts: [0, 2, 4] },
            { order: 'out of order', starts: [4, 0, 2] }
        ].forEach(({ order, starts }) => {
            it(`returns the cues sorted by start time when they are added ${order}`, () => {
                const tree = createUnderTest();
                const texts = { 0: 'First cue', 2: 'Second cue', 4: 'Third cue' };

                starts.forEach(start => tree.addCue({ startTime: start, endTime: start + 2, text: texts[start] }));

                expect(tree.getSize()).toBe(3);
                expect(tree.getAllCues().map(c => c.text)).toEqual(['First cue', 'Second cue', 'Third cue']);
            });
        });

        it('keeps all cues when they overlap', () => {
            const tree = createUnderTest();

            [
                { startTime: 0, endTime: 4, text: 'Long cue' },
                { startTime: 2, endTime: 3, text: 'Overlapping cue' },
                { startTime: 1, endTime: 5, text: 'Another overlapping cue' }
            ].forEach(cue => tree.addCue(cue));

            expect(tree.getSize()).toBe(3);
        });

        it('sorts the shorter cue first when cues have the same start time', () => {
            const tree = createUnderTest();

            tree.addCue({ startTime: 0, endTime: 2, text: 'Short cue' });
            tree.addCue({ startTime: 0, endTime: 4, text: 'Long cue' });

            expect(tree.getSize()).toBe(2);
            expect(tree.getAllCues().map(c => c.text)).toEqual(['Short cue', 'Long cue']);
        });

        it('keeps both cues sorted alphabetically when they have the same timing but different text', () => {
            const tree = createUnderTest();

            tree.addCue({ startTime: 0, endTime: 2, text: 'First cue' });
            tree.addCue({ startTime: 0, endTime: 2, text: 'Second cue' });

            expect(tree.getSize()).toBe(2);
            expect(tree.getAllCues().map(c => c.text)).toEqual(['First cue', 'Second cue']);
        });

        it('skips a duplicate cue with identical timing and text', () => {
            const tree = createUnderTest();
            const cue = { startTime: 0, endTime: 2, text: 'Test cue' };

            tree.addCue(cue);
            tree.addCue(cue);

            expect(tree.getSize()).toBe(1);
        });

        it('keeps HTML cues with identical timing and empty text when their content differs', () => {
            // The two rows of a single CEA-608 screen share the same timing and
            // have an empty VTTCue text; their content lives in cueHTMLElement.
            // Both must be kept.
            const tree = createUnderTest();
            const row1 = { startTime: 0, endTime: 1, text: '', cueID: 'sub_cea608_0', cueHTMLElement: makeHtmlCueElement('12:00:00.000', 'top: 80%;') };
            const row2 = { startTime: 0, endTime: 1, text: '', cueID: 'sub_cea608_1', cueHTMLElement: makeHtmlCueElement('SEG 0', 'top: 86%;') };

            tree.addCue(row1);
            tree.addCue(row2);

            expect(tree.getSize()).toBe(2);
            const ids = tree.getAllCues().map(c => c.cueID);
            expect(ids).toContain('sub_cea608_0');
            expect(ids).toContain('sub_cea608_1');
        });

        it('keeps HTML cues with identical timing and text when their position differs', () => {
            const tree = createUnderTest();
            const row1 = { startTime: 0, endTime: 1, text: '', cueID: 'sub_cea608_0', cueHTMLElement: makeHtmlCueElement('SAME TEXT', 'top: 80%;') };
            const row2 = { startTime: 0, endTime: 1, text: '', cueID: 'sub_cea608_1', cueHTMLElement: makeHtmlCueElement('SAME TEXT', 'top: 86%;') };

            tree.addCue(row1);
            tree.addCue(row2);

            expect(tree.getSize()).toBe(2);
        });

        it('skips a duplicate HTML cue with identical timing and content even when the cueIDs differ', () => {
            // A re-buffered/re-parsed 608 segment produces the same caption
            // again with a fresh cueID; it must still deduplicate.
            const tree = createUnderTest();
            const cue1 = { startTime: 0, endTime: 1, text: '', cueID: 'sub_cea608_0', cueHTMLElement: makeHtmlCueElement('x', 'top: 80%;') };
            const cue2 = { startTime: 0, endTime: 1, text: '', cueID: 'sub_cea608_7', cueHTMLElement: makeHtmlCueElement('x', 'top: 80%;') };

            tree.addCue(cue1);
            tree.addCue(cue2);

            expect(tree.getSize()).toBe(1);
        });

        it('keeps isd cues with identical timing when their content differs', () => {
            // IMSC/TTML cues carry their content in isd with an empty text.
            const tree = createUnderTest();
            const cue1 = { startTime: 0, endTime: 1, text: '', isd: { contents: ['a'] } };
            const cue2 = { startTime: 0, endTime: 1, text: '', isd: { contents: ['b'] } };

            tree.addCue(cue1);
            tree.addCue(cue2);

            expect(tree.getSize()).toBe(2);
        });

        [
            { order: 'the isd cue first', cues: [{ isd: { contents: ['a'] } }, {}] },
            { order: 'the cue without isd first', cues: [{}, { isd: { contents: ['a'] } }] }
        ].forEach(({ order, cues }) => {
            it(`keeps an isd cue and a cue without isd with identical timing and text when ${order} is added`, () => {
                const tree = createUnderTest();

                cues.forEach(cue => tree.addCue({ startTime: 0, endTime: 1, text: '', ...cue }));

                expect(tree.getSize()).toBe(2);
            });
        });

        it('skips a duplicate isd cue with identical timing and content', () => {
            const tree = createUnderTest();

            tree.addCue({ startTime: 0, endTime: 1, text: '', isd: { contents: ['a'] } });
            tree.addCue({ startTime: 0, endTime: 1, text: '', isd: { contents: ['a'] } });

            expect(tree.getSize()).toBe(1);
        });
    });

    describe('findCuesInRange', () => {
        [
            { title: 'the cue matching the range exactly', start: 2, end: 4, expected: ['Second cue'] },
            { title: 'the cues overlapping the range', start: 1, end: 3, expected: ['First cue', 'Second cue'] },
            { title: 'all cues overlapping a wider range', start: 1, end: 5, expected: ['First cue', 'Second cue', 'Third cue'] },
            { title: 'no cues for a range outside all cues', start: 10, end: 12, expected: [] }
        ].forEach(({ title, start, end, expected }) => {
            it(`returns ${title}`, () => {
                const tree = createUnderTest(FOUR_CUES);

                const cues = tree.findCuesInRange(start, end);

                expect(textsOf(cues)).toEqual([...expected].sort());
            });
        });

        it('returns both cues when an overlapping cue has the same start time', () => {
            const tree = createUnderTest(FOUR_CUES);
            tree.addCue({ startTime: 2, endTime: 5, text: 'Overlapping cue' });

            const cues = tree.findCuesInRange(2, 4);

            expect(textsOf(cues)).toEqual(['Overlapping cue', 'Second cue']);
        });
    });

    describe('findCuesAtTime', () => {
        [
            { title: 'the cue starting at the time', time: 2, expected: ['Second cue'] },
            { title: 'the cue spanning the time', time: 3, expected: ['Second cue'] },
            { title: 'no cues for a time outside all cues', time: 10, expected: [] }
        ].forEach(({ title, time, expected }) => {
            it(`returns ${title}`, () => {
                const tree = createUnderTest(FOUR_CUES.slice(0, 3));

                const cues = tree.findCuesAtTime(time);

                expect(cues.map(c => c.text)).toEqual(expected);
            });
        });
    });

    describe('findCuesAtTime in a subtree', () => {
        it('returns the cues of the right subtree that start at the time', () => {
            //    ┌─[2-5] Long cue
            // ─[2-3] Short cue
            //    └─[0-2] Earlier cue
            const tree = createUnderTest([
                { startTime: 2, endTime: 3, text: 'Short cue' },
                { startTime: 0, endTime: 2, text: 'Earlier cue' },
                { startTime: 2, endTime: 5, text: 'Long cue' }
            ]);

            const cues = tree.findCuesAtTime(2);

            expect(textsOf(cues)).toEqual(['Long cue', 'Short cue']);
        });
    });

    describe('removeCue', () => {
        [
            { title: 'a leaf node', cue: FOUR_CUES[3] },
            { title: 'a node with one child', cue: FOUR_CUES[2] },
            { title: 'the root node with two children', cue: FOUR_CUES[1] }
        ].forEach(({ title, cue }) => {
            it(`removes ${title} and returns true`, () => {
                const tree = createUnderTest(FOUR_CUES);

                const result = tree.removeCue({ ...cue });

                expect(result).toBe(true);
                expect(tree.getSize()).toBe(3);
                const allCues = tree.getAllCues();
                expect(allCues).toHaveLength(3);
                expect(allCues.some(c => c.text === cue.text)).toBe(false);
            });
        });

        it('removes a node that has only a left child and moves the child up', () => {
            // ─[2-4] Second cue
            //    └─[0-2] First cue
            const tree = createUnderTest([FOUR_CUES[1], FOUR_CUES[0]]);

            const result = tree.removeCue({ ...FOUR_CUES[1] });

            expect(result).toBe(true);
            expect(tree.getSize()).toBe(1);
            expect(tree.root.cue.text).toBe('First cue');
            expect(tree.root.left).toBeNull();
            expect(tree.findCuesAtTime(1).map(c => c.text)).toEqual(['First cue']);
        });

        it('replaces a removed node by the leftmost cue of its right subtree', () => {
            //    ┌─[8-9]
            //    │  └─[6-7]
            // ─[4-5]
            //    └─[2-3]
            const cues = [4, 2, 8, 6].map(start => ({ startTime: start, endTime: start + 1, text: `${start}` }));
            const tree = createUnderTest(cues);

            const result = tree.removeCue({ ...cues[0] });

            expect(result).toBe(true);
            expect(tree.root.cue.text).toBe('6');
            expect(tree.getAllCues().map(c => c.text)).toEqual(['2', '6', '8']);
            expect(tree.findCuesInRange(0, 10).map(c => c.text).sort()).toEqual(['2', '6', '8']);
        });

        it('returns false and keeps all cues when the cue is not in the tree', () => {
            const tree = createUnderTest(FOUR_CUES);

            const result = tree.removeCue({ startTime: 10, endTime: 12, text: 'Non-existent' });

            expect(result).toBe(false);
            expect(tree.getSize()).toBe(4);
        });

        it('returns false and keeps all cues when the cue is not in the tree and starts before all cues', () => {
            const tree = createUnderTest(FOUR_CUES);
            const cuesBefore = tree.getAllCues();

            const result = tree.removeCue({ startTime: -2, endTime: -1, text: 'Non-existent' });

            expect(result).toBe(false);
            expect(tree.getSize()).toBe(4);
            expect(tree.getAllCues()).toEqual(cuesBefore);
        });

        it('keeps the remaining cues searchable after the root is removed', () => {
            const tree = createUnderTest(FOUR_CUES);

            tree.removeCue({ startTime: 2, endTime: 4, text: 'Second cue' });

            expect(tree.getAllCues()).toHaveLength(3);
            expect(tree.findCuesInRange(0, 6)).toHaveLength(2);
        });

        it('empties the tree when all cues are removed', () => {
            const tree = createUnderTest(FOUR_CUES);

            const results = tree.getAllCues().map(cue => tree.removeCue(cue));

            expect(results).toEqual([true, true, true, true]);
            expect(tree.getSize()).toBe(0);
            expect(tree.getAllCues()).toEqual([]);
        });

        it('removes only the matching cue when another cue has identical timing but different text', () => {
            const tree = createUnderTest(FOUR_CUES);
            tree.addCue({ startTime: 2, endTime: 4, text: 'Different text' });

            const result = tree.removeCue({ startTime: 2, endTime: 4, text: 'Second cue' });

            expect(result).toBe(true);
            expect(tree.getSize()).toBe(4);
            const remainingCues = tree.getAllCues();
            expect(remainingCues.some(c => c.text === 'Different text')).toBe(true);
            expect(remainingCues.some(c => c.text === 'Second cue')).toBe(false);
        });
    });

    describe('clear', () => {
        it('removes all cues', () => {
            const tree = createUnderTest(FOUR_CUES);

            tree.clear();

            expect(tree.getSize()).toBe(0);
            expect(tree.getAllCues()).toEqual([]);
            expect(tree.findCuesAtTime(3)).toEqual([]);
        });

        it('accepts new cues after it was cleared', () => {
            const tree = createUnderTest(FOUR_CUES);
            tree.clear();

            tree.addCue({ ...FOUR_CUES[0] });

            expect(tree.getSize()).toBe(1);
            expect(tree.findCuesAtTime(1).map(c => c.text)).toEqual(['First cue']);
        });
    });

    describe('balance after adding and removing cues', () => {
        // Checks the AVL and interval invariants of a subtree and returns its height
        function checkNode(node) {
            if (!node) {
                return 0;
            }
            const leftHeight = checkNode(node.left);
            const rightHeight = checkNode(node.right);
            expect(Math.abs(leftHeight - rightHeight), `balance of [${node.start}-${node.end}]`).toBeLessThanOrEqual(1);
            expect(node.height, `height of [${node.start}-${node.end}]`).toBe(1 + Math.max(leftHeight, rightHeight));
            const leftMaxEnd = node.left ? node.left.maxEnd : 0;
            const rightMaxEnd = node.right ? node.right.maxEnd : 0;
            const expectedMaxEnd = Math.max(node.end, leftMaxEnd, rightMaxEnd);
            expect(node.maxEnd, `maxEnd of [${node.start}-${node.end}]`).toBe(expectedMaxEnd);
            return node.height;
        }

        function checkTree(tree, expectedCues) {
            checkNode(tree.root);
            expect(tree.getAllCues()).toEqual(sortByTime(expectedCues));
            expect(tree.getSize()).toBe(expectedCues.length);
        }

        function sortByTime(cues) {
            return [...cues].sort((a, b) => a.startTime - b.startTime || a.endTime - b.endTime);
        }

        function createCue(startTime) {
            return { startTime, endTime: startTime + 1, text: '' };
        }

        it('keeps its invariants when a cue is added to a subtree that a removal left unbalanced', () => {
            const tree = createUnderTest();
            const cues = new Map();
            const add = (start) => {
                const cue = createCue(start);
                tree.addCue(cue);
                if (!cues.has(start)) {
                    cues.set(start, cue);
                }
            };
            const remove = (start) => {
                expect(tree.removeCue(cues.get(start))).toBe(true);
                cues.delete(start);
            };

            [5, 20, 21, 9].forEach(add);
            remove(5);
            [10, 24, 13, 15].forEach(add);
            remove(9);
            add(13);
            add(12);

            checkTree(tree, Array.from(cues.values()));
        });

        it('stays balanced when old cues are pruned and earlier cues are added again', () => {
            const tree = createUnderTest();
            let cues = [];

            for (let start = 0; start < 200; start += 2) {
                const cue = createCue(start);
                tree.addCue(cue);
                cues.push(cue);
                // Live pruning: remove the cues more than 20 s behind the newest one
                cues.filter(c => c.startTime < start - 20).forEach(c => expect(tree.removeCue(c)).toBe(true));
                cues = cues.filter(c => c.startTime >= start - 20);
                checkTree(tree, cues);
            }
            // Seek back: the cues of the pruned range are added again
            for (let start = 1; start < 100; start += 2) {
                const cue = createCue(start);
                tree.addCue(cue);
                cues.push(cue);
                checkTree(tree, cues);
            }
        });

        it('keeps its invariants and finds the right cues for random additions and removals', () => {
            let seed = 7;
            const random = () => {
                seed = (seed * 1103515245 + 12345) % 2147483648;
                return seed / 2147483648;
            };

            for (let run = 0; run < 50; run++) {
                const tree = createUnderTest();
                const cues = new Map();
                for (let i = 0; i < 60; i++) {
                    if (cues.size > 0 && random() < 0.4) {
                        const oldest = Math.min(...cues.keys());
                        expect(tree.removeCue(cues.get(oldest))).toBe(true);
                        cues.delete(oldest);
                    } else {
                        const start = Math.floor(random() * 40);
                        const cue = createCue(start);
                        tree.addCue(cue);
                        if (!cues.has(start)) {
                            cues.set(start, cue);
                        }
                    }
                    checkTree(tree, Array.from(cues.values()));

                    const queryStart = Math.floor(random() * 40);
                    const expectedInRange = Array.from(cues.values())
                        .filter(c => c.startTime < queryStart + 5 && queryStart < c.endTime);
                    const foundInRange = tree.findCuesInRange(queryStart, queryStart + 5);
                    expect(sortByTime(foundInRange)).toEqual(sortByTime(expectedInRange));
                }
            }
        });
    });
});
