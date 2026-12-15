import IsoFile from '../../../../src/streaming/utils/IsoFile.js';
import BoxParser from '../../../../src/streaming/utils/BoxParser.js';
import FileLoader from '../../helpers/FileLoader.js';

import {expect} from 'chai';

const context = {};
const isoFile = IsoFile(context).create();

describe('IsoFile', function () {
    describe('when no parsed file has been set', () => {
        it('should return null when getBoxes is called and no parsed file has been set', () => {
            const boxes = isoFile.getBoxes('test');

            expect(boxes).to.be.instanceOf(Array);
            expect(boxes).to.be.empty;
        });

        it('should return null when getBox is called and no parsed file has been set', () => {
            const box = isoFile.getBox('test');

            expect(box).to.be.null;
        });

        it('should return null when getLastBox is called and no parsed file has been set', () => {
            const lastBox = isoFile.getLastBox();

            expect(lastBox).to.be.null;
        });

        it('should return null when getBox is called and type is undefined', () => {
            const box = isoFile.getBox();

            expect(box).to.be.null;
        });
    });
    describe('when incorrect parsed file has been set', () => {
        it('should return an empty array when getBoxes is called and type is undefined', () => {
            isoFile.setData({boxes: [{type: 'typeA'}, {type: 'typeB'}]});
            const boxes = isoFile.getBoxes();

            expect(boxes).to.be.instanceOf(Array);
            expect(boxes).to.be.empty;
        });

        it('should return null when getLastBox is called and parsedFile has no boxes attribute', () => {
            isoFile.setData({});
            const box = isoFile.getLastBox();

            expect(box).to.be.null;
        });

        it('should return an empty array when getBoxes is called and parsedFile has no boxes attribute', () => {
            isoFile.setData({});
            const boxes = isoFile.getBoxes('typeA');

            expect(boxes).to.be.instanceOf(Array);
            expect(boxes).to.be.empty;
        });

        it('should return null when getBox is called and parsedFile has no boxes attribute', () => {
            isoFile.setData({});
            const box = isoFile.getBox('typeA');

            expect(box).to.be.null;
        });

        it('should return null when getBox is called and parsedFile has an empty boxes array attribute', () => {
            isoFile.setData({boxes: []});
            const box = isoFile.getBox('typeA');

            expect(box).to.be.null;
        });

        it('should return null when getBox is called and parsedFile is incorrect', () => {
            isoFile.setData({boxes: 'typeA'});
            const box = isoFile.getBox('typeA');

            expect(box).to.be.null;
        });
    });

    describe('when a list of boxes has been set', () => {
        before(() => {
            isoFile.setData({
                boxes: [
                    {type: 'typeA', offset: 0, size: 8},
                    {type: 'typeB', offset: 8, size: 24, boxes: [{type: 'typeC'}, {type: 'typeA'}]},
                    {type: 'typeD', offset: 32, size: 100, incomplete: true}
                ]
            });
        });

        it('should return the first box of a type when getBox is called', () => {
            const box = isoFile.getBox('typeA');

            expect(box.type).to.equal('typeA');
            expect(box.offset).to.equal(0);
            expect(box.size).to.equal(8);
            expect(box.isComplete).to.be.true;
        });

        it('should return the child boxes too when getBoxes is called', () => {
            const boxes = isoFile.getBoxes('typeA');

            expect(boxes).to.have.lengthOf(2);
            expect(isoFile.getBox('typeC').type).to.equal('typeC');
        });

        it('should return the child boxes of a box', () => {
            const box = isoFile.getBox('typeB');

            expect(box.getChildBox('typeC').type).to.equal('typeC');
            expect(box.getChildBoxes('typeA')).to.have.lengthOf(1);
        });

        it('should return an incomplete last box when getLastBox is called', () => {
            const box = isoFile.getLastBox();

            expect(box.type).to.equal('typeD');
            expect(box.offset).to.equal(32);
            expect(box.size).to.equal(100);
            expect(box.isComplete).to.be.false;
        });
    });

    describe('when a correct parsed file has been set', () => {
        let parsedFile;

        before(async () => {
            const arrayBuffer = await FileLoader.loadArrayBufferFile('/data/mss/mss_moof.mp4');
            parsedFile = BoxParser(context).getInstance().parse(arrayBuffer);
        });

        it('should return null when getBox is called and type is not present in boxes array', () => {
            const box = parsedFile.getBox('emsg');

            expect(box).to.be.null;
        });

        it('should return the good box when getBox is called and type is present in boxes array', () => {
            const box = parsedFile.getBox('mfhd');

            expect(box).not.to.be.null;
            expect(box.type).to.equal('mfhd');
        });

        it('should return the fields of a box', () => {
            const moof = parsedFile.getBox('moof');
            const trun = moof.getChildBox('traf').getChildBox('trun');

            expect(moof.offset).to.equal(0);
            expect(trun.samples).to.have.lengthOf(trun.sample_count);
            expect(trun.samples[0].sample_size).to.be.above(0);
        });

        it('should return the good box when getLastBox is called', () => {
            const box = parsedFile.getLastBox();

            expect(box).not.to.be.null;
            expect(box.type).to.equal('mdat');
            expect(box.isComplete).to.be.true;
            expect(box.offset + box.size).to.equal(64748);
        });
    });
});
