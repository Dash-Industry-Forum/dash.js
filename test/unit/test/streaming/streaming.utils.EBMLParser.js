import EBMLParser from '../../../../src/streaming/utils/EBMLParser.js';

import {expect} from 'chai';

const context = {};

describe('EBMLParser', function () {
    function createParser(bytes) {
        return EBMLParser(context).create({ data: new Uint8Array(bytes).buffer });
    }

    describe('getMatroskaFloat', function () {
        it('should read a 4 byte float and advance by 4 bytes', function () {
            const parser = createParser([0x3f, 0xc0, 0x00, 0x00, 0xff]); // 1.5

            expect(parser.getMatroskaFloat(4)).to.equal(1.5);
            expect(parser.getPos()).to.equal(4);
        });

        it('should read an 8 byte float and advance by 8 bytes', function () {
            const parser = createParser([0x40, 0xb3, 0x88, 0x00, 0x00, 0x00, 0x00, 0x00, 0xff]); // 5000

            expect(parser.getMatroskaFloat(8)).to.equal(5000);
            expect(parser.getPos()).to.equal(8);
        });

        it('should read a 0 byte float as 0 without advancing', function () {
            const parser = createParser([0xff]);

            expect(parser.getMatroskaFloat(0)).to.equal(0);
            expect(parser.getPos()).to.equal(0);
        });

        [1, 2, 3, 5, 6, 7, 9].forEach((size) => {
            it(`should throw for a ${size} byte float`, function () {
                const parser = createParser(new Array(10).fill(0));

                expect(() => parser.getMatroskaFloat(size)).to.throw(`Invalid float size ${size}`);
            });
        });
    });
});
