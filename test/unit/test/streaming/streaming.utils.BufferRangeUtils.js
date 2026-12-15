import {
    getBufferedEndBefore,
    getBufferedTimeInInterval
} from '../../../../src/streaming/utils/BufferRangeUtils.js';
import CustomTimeRanges from '../../../../src/streaming/utils/CustomTimeRanges.js';
import {expect} from 'chai';

const context = {};

function createTimeRanges(ranges = []) {
    const timeRanges = CustomTimeRanges(context).create();
    ranges.forEach((range) => timeRanges.add(range.start, range.end));
    return timeRanges;
}

describe('BufferRangeUtils', function () {
    describe('getBufferedTimeInInterval', function () {
        const ranges = createTimeRanges([{ start: 0, end: 16 }, { start: 24, end: 40 }]);

        it('should return 0 without ranges', function () {
            expect(getBufferedTimeInInterval(null, 0, 10)).to.equal(0);
            expect(getBufferedTimeInInterval(createTimeRanges(), 0, 10)).to.equal(0);
        });

        it('should include the ranges behind a gap', function () {
            expect(getBufferedTimeInInterval(ranges, 9, 40)).to.equal(23);
        });

        it('should only count the buffered time within the interval', function () {
            expect(getBufferedTimeInInterval(ranges, 9, 30)).to.equal(13);
            expect(getBufferedTimeInInterval(ranges, 17, 23)).to.equal(0);
        });
    });

    describe('getBufferedEndBefore', function () {
        const ranges = createTimeRanges([{ start: 0, end: 16 }, { start: 24, end: 40 }]);

        it('should return NaN without ranges in front of time', function () {
            expect(getBufferedEndBefore(null, 10)).to.be.NaN;
            expect(getBufferedEndBefore(createTimeRanges(), 10)).to.be.NaN;
            expect(getBufferedEndBefore(ranges, 0)).to.be.NaN;
        });

        it('should return the end of the last range in front of time, including ranges behind a gap', function () {
            expect(getBufferedEndBefore(ranges, 50)).to.equal(40);
            expect(getBufferedEndBefore(ranges, 20)).to.equal(16);
        });

        it('should limit the end to time and ignore ranges starting at or after time', function () {
            expect(getBufferedEndBefore(ranges, 30)).to.equal(30);
            expect(getBufferedEndBefore(ranges, 24)).to.equal(16);
        });
    });
});
