import {CueIntervalTree} from '../../../../src/streaming/text/CueIntervalTree.js';
import {expect} from 'chai';

describe('IntervalTree', function () {

    let intervalTree;

    beforeEach(function () {
        intervalTree = new CueIntervalTree();
    });

    describe('Constructor', function () {
        it('should create an empty interval tree', function () {
            expect(intervalTree.getSize()).to.equal(0);
            expect(intervalTree.getAllCues()).to.deep.equal([]);
        });
    });

    describe('Method addCue', function () {
        it('should add a single cue to the tree', function () {
            const cue = {
                startTime: 0,
                endTime: 2,
                text: 'Test cue'
            };

            intervalTree.addCue(cue);

            expect(intervalTree.getSize()).to.equal(1);
            const allCues = intervalTree.getAllCues();
            expect(allCues).to.have.length(1);
            expect(allCues[0]).to.equal(cue);
        });

        it('should add multiple cues in order', function () {
            const cues = [
                { startTime: 0, endTime: 2, text: 'First cue' },
                { startTime: 2, endTime: 4, text: 'Second cue' },
                { startTime: 4, endTime: 6, text: 'Third cue' }
            ];

            cues.forEach(cue => intervalTree.addCue(cue));

            expect(intervalTree.getSize()).to.equal(3);
            const allCues = intervalTree.getAllCues();
            expect(allCues).to.have.length(3);
            expect(allCues[0].text).to.equal('First cue');
            expect(allCues[1].text).to.equal('Second cue');
            expect(allCues[2].text).to.equal('Third cue');
        });

        it('should add multiple cues out of order', function () {
            const cues = [
                { startTime: 4, endTime: 6, text: 'Third cue' },
                { startTime: 0, endTime: 2, text: 'First cue' },
                { startTime: 2, endTime: 4, text: 'Second cue' }
            ];

            cues.forEach(cue => intervalTree.addCue(cue));

            expect(intervalTree.getSize()).to.equal(3);
            const allCues = intervalTree.getAllCues();
            expect(allCues).to.have.length(3);
            // Should be sorted by start time
            expect(allCues[0].text).to.equal('First cue');
            expect(allCues[1].text).to.equal('Second cue');
            expect(allCues[2].text).to.equal('Third cue');
        });

        it('should handle overlapping cues', function () {
            const cues = [
                { startTime: 0, endTime: 4, text: 'Long cue' },
                { startTime: 2, endTime: 3, text: 'Overlapping cue' },
                { startTime: 1, endTime: 5, text: 'Another overlapping cue' }
            ];

            cues.forEach(cue => intervalTree.addCue(cue));

            expect(intervalTree.getSize()).to.equal(3);
        });

        it('should handle cues with same start time but different end times', function () {
            const cues = [
                { startTime: 0, endTime: 2, text: 'Short cue' },
                { startTime: 0, endTime: 4, text: 'Long cue' }
            ];

            cues.forEach(cue => intervalTree.addCue(cue));

            expect(intervalTree.getSize()).to.equal(2);
            const allCues = intervalTree.getAllCues();
            expect(allCues[0].text).to.equal('Short cue'); // Should come first (shorter end time)
            expect(allCues[1].text).to.equal('Long cue');
        });

        it('should handle cues with same timing but different text', function () {
            const cues = [
                { startTime: 0, endTime: 2, text: 'First cue' },
                { startTime: 0, endTime: 2, text: 'Second cue' }
            ];

            cues.forEach(cue => intervalTree.addCue(cue));

            expect(intervalTree.getSize()).to.equal(2);
            const allCues = intervalTree.getAllCues();
            expect(allCues[0].text).to.equal('First cue'); // Alphabetical order
            expect(allCues[1].text).to.equal('Second cue');
        });

        it('should skip duplicate cues with identical timing and text', function () {
            const cue = { startTime: 0, endTime: 2, text: 'Test cue' };

            intervalTree.addCue(cue);
            intervalTree.addCue(cue);

            expect(intervalTree.getSize()).to.equal(1);
        });

        function makeHtmlCueElement(text, cssText) {
            const element = document.createElement('div');
            element.style.cssText = cssText;
            element.textContent = text;
            return element;
        }

        it('should keep HTML cues with identical timing and empty text but different content', function () {
            // The two rows of a single CEA-608 screen share the same timing and
            // have an empty VTTCue text; their content lives in cueHTMLElement.
            // Both must be kept.
            const row1 = { startTime: 0, endTime: 1, text: '', cueID: 'sub_cea608_0', cueHTMLElement: makeHtmlCueElement('12:00:00.000', 'top: 80%;') };
            const row2 = { startTime: 0, endTime: 1, text: '', cueID: 'sub_cea608_1', cueHTMLElement: makeHtmlCueElement('SEG 0', 'top: 86%;') };

            intervalTree.addCue(row1);
            intervalTree.addCue(row2);

            expect(intervalTree.getSize()).to.equal(2);
            const ids = intervalTree.getAllCues().map(c => c.cueID);
            expect(ids).to.include('sub_cea608_0');
            expect(ids).to.include('sub_cea608_1');
        });

        it('should keep HTML cues with identical timing and text but different position', function () {
            const row1 = { startTime: 0, endTime: 1, text: '', cueID: 'sub_cea608_0', cueHTMLElement: makeHtmlCueElement('SAME TEXT', 'top: 80%;') };
            const row2 = { startTime: 0, endTime: 1, text: '', cueID: 'sub_cea608_1', cueHTMLElement: makeHtmlCueElement('SAME TEXT', 'top: 86%;') };

            intervalTree.addCue(row1);
            intervalTree.addCue(row2);

            expect(intervalTree.getSize()).to.equal(2);
        });

        it('should skip duplicate HTML cues with identical timing and content even when cueIDs differ', function () {
            // A re-buffered/re-parsed 608 segment produces the same caption
            // again with a fresh cueID; it must still deduplicate.
            const cue1 = { startTime: 0, endTime: 1, text: '', cueID: 'sub_cea608_0', cueHTMLElement: makeHtmlCueElement('x', 'top: 80%;') };
            const cue2 = { startTime: 0, endTime: 1, text: '', cueID: 'sub_cea608_7', cueHTMLElement: makeHtmlCueElement('x', 'top: 80%;') };

            intervalTree.addCue(cue1);
            intervalTree.addCue(cue2);

            expect(intervalTree.getSize()).to.equal(1);
        });

        it('should keep isd cues with identical timing but different content', function () {
            // IMSC/TTML cues carry their content in isd with an empty text.
            const cue1 = { startTime: 0, endTime: 1, text: '', isd: { contents: ['a'] } };
            const cue2 = { startTime: 0, endTime: 1, text: '', isd: { contents: ['b'] } };

            intervalTree.addCue(cue1);
            intervalTree.addCue(cue2);

            expect(intervalTree.getSize()).to.equal(2);
        });
    });

    describe('Method findCuesInRange', function () {
        beforeEach(function () {
            const cues = [
                { startTime: 0, endTime: 2, text: 'First cue' },
                { startTime: 2, endTime: 4, text: 'Second cue' },
                { startTime: 4, endTime: 6, text: 'Third cue' },
                { startTime: 6, endTime: 8, text: 'Fourth cue' }
            ];
            cues.forEach(cue => intervalTree.addCue(cue));
        });

        it('should find cues in exact range', function () {
            const cues = intervalTree.findCuesInRange(2, 4);
            expect(cues).to.have.length(1);
            expect(cues[0].text).to.equal('Second cue');
        });

        it('should find overlapping cues', function () {
            const cues = intervalTree.findCuesInRange(1, 3);
            expect(cues).to.have.length(2);
            expect(cues.some(c => c.text === 'First cue')).to.be.true;
            expect(cues.some(c => c.text === 'Second cue')).to.be.true;
        });

        it('should find multiple overlapping cues', function () {
            const cues = intervalTree.findCuesInRange(1, 5);
            expect(cues).to.have.length(3);
            expect(cues.some(c => c.text === 'First cue')).to.be.true;
            expect(cues.some(c => c.text === 'Second cue')).to.be.true;
            expect(cues.some(c => c.text === 'Third cue')).to.be.true;
        });

        it('should return empty array for non-overlapping range', function () {
            const cues = intervalTree.findCuesInRange(10, 12);
            expect(cues).to.deep.equal([]);
        });

        it('should handle point queries', function () {
            const cues = intervalTree.findCuesAtTime(2);
            expect(cues).to.have.length(1);
            expect(cues[0].text).to.equal('Second cue');
        });

        it('should handle overlapping cues with same start time', function () {
            // Add overlapping cues
            intervalTree.addCue({ startTime: 2, endTime: 5, text: 'Overlapping cue' });

            const cues = intervalTree.findCuesInRange(2, 4);
            expect(cues).to.have.length(2);
            expect(cues.some(c => c.text === 'Second cue')).to.be.true;
            expect(cues.some(c => c.text === 'Overlapping cue')).to.be.true;
        });
    });

    describe('Method findCuesAtTime', function () {
        beforeEach(function () {
            const cues = [
                { startTime: 0, endTime: 2, text: 'First cue' },
                { startTime: 2, endTime: 4, text: 'Second cue' },
                { startTime: 4, endTime: 6, text: 'Third cue' }
            ];
            cues.forEach(cue => intervalTree.addCue(cue));
        });

        it('should find cue at exact start time', function () {
            const cues = intervalTree.findCuesAtTime(2);
            expect(cues).to.have.length(1);
            expect(cues[0].text).to.equal('Second cue');
        });

        it('should find cue at middle time', function () {
            const cues = intervalTree.findCuesAtTime(3);
            expect(cues).to.have.length(1);
            expect(cues[0].text).to.equal('Second cue');
        });

        it('should return empty array for time outside all cues', function () {
            const cues = intervalTree.findCuesAtTime(10);
            expect(cues).to.deep.equal([]);
        });
    });

    describe('Method removeCue', function () {
        beforeEach(function () {
            const cues = [
                { startTime: 0, endTime: 2, text: 'First cue' },
                { startTime: 2, endTime: 4, text: 'Second cue' },
                { startTime: 4, endTime: 6, text: 'Third cue' },
                { startTime: 6, endTime: 8, text: 'Fourth cue' }
            ];
            cues.forEach(cue => intervalTree.addCue(cue));
            
            // Visual representation of the initial tree structure:
            //        ┌─[6-8] Fourth cue
            //    ┌─[4-6] Third cue
            // ─[2-4] Second cue
            //    └─[0-2] First cue
        });

        it('should remove a cue and return true', function () {
            const cueToRemove = { startTime: 2, endTime: 4, text: 'Second cue' };
            const result = intervalTree.removeCue(cueToRemove);

            expect(result).to.be.true;
            expect(intervalTree.getSize()).to.equal(3);
            const allCues = intervalTree.getAllCues();
            expect(allCues).to.have.length(3);
            expect(allCues.some(c => c.text === 'Second cue')).to.be.false;
        });

        it('should return false when removing non-existent cue', function () {
            const nonExistentCue = { startTime: 10, endTime: 12, text: 'Non-existent' };
            const result = intervalTree.removeCue(nonExistentCue);

            expect(result).to.be.false;
            expect(intervalTree.getSize()).to.equal(4);
        });

        it('should return false and keep all cues when removing a non-existent cue before all cues', function () {
            const cuesBefore = intervalTree.getAllCues();
            const result = intervalTree.removeCue({ startTime: -2, endTime: -1, text: 'Non-existent' });

            expect(result).to.be.false;
            expect(intervalTree.getSize()).to.equal(4);
            expect(intervalTree.getAllCues()).to.deep.equal(cuesBefore);
        });

        it('should remove leaf node correctly', function () {
            const leafCue = { startTime: 6, endTime: 8, text: 'Fourth cue' };

            const result = intervalTree.removeCue(leafCue);

            expect(result).to.be.true;
            expect(intervalTree.getSize()).to.equal(3);
            const allCues = intervalTree.getAllCues();
            expect(allCues.some(c => c.text === 'Fourth cue')).to.be.false;
        });

        it('should remove node with one child correctly', function () {
            // Remove "Third cue" which has one child (Fourth cue)
            const cueToRemove = { startTime: 4, endTime: 6, text: 'Third cue' };
            const result = intervalTree.removeCue(cueToRemove);

            expect(result).to.be.true;
            expect(intervalTree.getSize()).to.equal(3);
            const allCues = intervalTree.getAllCues();
            expect(allCues.some(c => c.text === 'Third cue')).to.be.false;
        });

        it('should remove node with two children correctly', function () {
            // Remove "Second cue" which is the root with both left and right children
            const cueToRemove = { startTime: 2, endTime: 4, text: 'Second cue' };
            const result = intervalTree.removeCue(cueToRemove);

            expect(result).to.be.true;
            expect(intervalTree.getSize()).to.equal(3);
            const allCues = intervalTree.getAllCues();
            expect(allCues.some(c => c.text === 'Second cue')).to.be.false;
        });

        it('should maintain tree balance after removal', function () {
            const cueToRemove = { startTime: 2, endTime: 4, text: 'Second cue' };

            intervalTree.removeCue(cueToRemove);

            // Verify the tree is still functional
            const allCues = intervalTree.getAllCues();
            expect(allCues).to.have.length(3);
            
            // Test that search still works
            const searchResult = intervalTree.findCuesInRange(0, 6);
            expect(searchResult).to.have.length(2);
        });

        it('should handle removing all cues', function () {
            const allCues = intervalTree.getAllCues();
            
            allCues.forEach((cue) => {
                expect(intervalTree.removeCue(cue)).to.be.true;
            });

            expect(intervalTree.getSize()).to.equal(0);
            expect(intervalTree.getAllCues()).to.deep.equal([]);
        });

        it('should handle removing cues with identical timing but different text', function () {
            // Add a cue with identical timing but different text
            intervalTree.addCue({ startTime: 2, endTime: 4, text: 'Different text' });
            
            const cueToRemove = { startTime: 2, endTime: 4, text: 'Second cue' };
            const result = intervalTree.removeCue(cueToRemove);

            expect(result).to.be.true;
            expect(intervalTree.getSize()).to.equal(4);
            
            // The cue with different text should still be there
            const remainingCues = intervalTree.getAllCues();
            expect(remainingCues.some(c => c.text === 'Different text')).to.be.true;
            expect(remainingCues.some(c => c.text === 'Second cue')).to.be.false;
        });
    });

    describe('balance after adding and removing cues', function () {
        // Checks the AVL and interval invariants of a subtree and returns its height
        function checkNode(node) {
            if (!node) {
                return 0;
            }
            const leftHeight = checkNode(node.left);
            const rightHeight = checkNode(node.right);
            expect(Math.abs(leftHeight - rightHeight), `balance of [${node.start}-${node.end}]`).to.be.at.most(1);
            expect(node.height, `height of [${node.start}-${node.end}]`).to.equal(1 + Math.max(leftHeight, rightHeight));
            const leftMaxEnd = node.left ? node.left.maxEnd : 0;
            const rightMaxEnd = node.right ? node.right.maxEnd : 0;
            const expectedMaxEnd = Math.max(node.end, leftMaxEnd, rightMaxEnd);
            expect(node.maxEnd, `maxEnd of [${node.start}-${node.end}]`).to.equal(expectedMaxEnd);
            return node.height;
        }

        function checkTree(tree, expectedCues) {
            checkNode(tree.root);
            const sortedCues = [...expectedCues].sort((a, b) => a.startTime - b.startTime || a.endTime - b.endTime);
            expect(tree.getAllCues()).to.deep.equal(sortedCues);
            expect(tree.getSize()).to.equal(expectedCues.length);
        }

        function createCue(startTime) {
            return { startTime, endTime: startTime + 1, text: '' };
        }

        it('should not throw when a cue is added to a subtree that a removal left unbalanced', function () {
            const tree = new CueIntervalTree();
            const cues = new Map();
            const add = (start) => {
                const cue = createCue(start);
                tree.addCue(cue);
                if (!cues.has(start)) {
                    cues.set(start, cue);
                }
            };
            const remove = (start) => {
                expect(tree.removeCue(cues.get(start))).to.be.true;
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

        it('should stay balanced when old cues are pruned and earlier cues are added again', function () {
            const tree = new CueIntervalTree();
            let cues = [];
            for (let start = 0; start < 200; start += 2) {
                const cue = createCue(start);
                tree.addCue(cue);
                cues.push(cue);
                // Live pruning: remove the cues more than 20 s behind the newest one
                cues.filter(c => c.startTime < start - 20).forEach(c => expect(tree.removeCue(c)).to.be.true);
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

        it('should keep its invariants and find the right cues for random additions and removals', function () {
            let seed = 7;
            const random = () => {
                seed = (seed * 1103515245 + 12345) % 2147483648;
                return seed / 2147483648;
            };

            for (let run = 0; run < 50; run++) {
                const tree = new CueIntervalTree();
                const cues = new Map();
                for (let i = 0; i < 60; i++) {
                    if (cues.size > 0 && random() < 0.4) {
                        const oldest = Math.min(...cues.keys());
                        expect(tree.removeCue(cues.get(oldest))).to.be.true;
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
                    expect(tree.findCuesInRange(queryStart, queryStart + 5)).to.have.deep.members(expectedInRange);
                }
            }
        });
    });
});
