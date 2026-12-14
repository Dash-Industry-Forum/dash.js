import SourceBufferSink from '../../../../src/streaming/SourceBufferSink.js';
import FactoryMaker from '../../../../src/core/FactoryMaker.js';
import Errors from '../../../../src/core/errors/Errors.js';

import Settings from '../../../../src/core/Settings.js';
import TextSourceBufferMock from '../../mocks/TextSourceBufferMock.js';
import TextControllerMock from '../../mocks/TextControllerMock.js';
import MediaSourceBufferMock from '../../mocks/MediaSourceBufferMock.js';
import MediaSourceMock from '../../mocks/MediaSourceMock.js';

import {expect} from 'chai';
const context = {};


describe('SourceBufferSink', function () {

    let sink;
    let textControllerMock;
    let streamInfo = {
        id: '1'
    };
    let mediaSource;

    beforeEach(function () {
        textControllerMock = new TextControllerMock();
        mediaSource = new MediaSourceMock();
        sink = SourceBufferSink(context).create({ textController: textControllerMock, mediaSource });
        FactoryMaker.setSingletonInstance(context, 'TextController', textControllerMock);
    });

    afterEach(function () {
        if (sink) {
            sink.reset();
        }
        sink = null;
    });

    describe('Method createSourceBuffer', function () {
        it('should create and return a buffer', function (done) {
            let mediaInfo = {
                codec: 'video/webm; codecs="vp8, vorbis"'
            };

            sink.initializeForFirstUse(streamInfo, mediaInfo)
                .then(() => {
                    expect(sink.getBuffer()).to.be.instanceOf(MediaSourceBufferMock); // jshint ignore:line
                    done();
                })
                .catch((e) => {
                    done(e);
                });
        });

        it('should create and return a text buffer if codec is of type application/mp4;codecs="stpp"', function (done) {
            let mediaInfo = {
                codec: 'application/mp4;codecs="stpp"',
                streamInfo
            };

            sink.initializeForFirstUse(mediaInfo)
                .then(() => {
                    expect(sink.getBuffer()).to.be.instanceOf(TextSourceBufferMock); // jshint ignore:line
                    done();
                })
                .catch((e) => {
                    done(e);
                });
        });

        it('should create and return a text buffer if codec is of type application/mp4;codecs="wvtt"', function (done) {
            let mediaInfo = {
                codec: 'application/mp4;codecs="wvtt"',
                streamInfo
            };

            sink.initializeForFirstUse(mediaInfo)
                .then(() => {
                    expect(sink.getBuffer()).to.be.instanceOf(TextSourceBufferMock); // jshint ignore:line
                    done();
                })
                .catch((e) => {
                    done(e);
                });
        });

        it('should create and return a text buffer if of type text and not fragmented', function (done) {
            let mediaInfo = {
                type: 'text',
                isFragmented: false,
                streamInfo
            };

            sink.initializeForFirstUse(mediaInfo)
                .then(() => {
                    expect(sink.getBuffer()).to.be.instanceOf(TextSourceBufferMock); // jshint ignore:line
                    done();
                })
                .catch((e) => {
                    done(e);
                });
        });

        it('should throw an error if codec is unknown', function (done) {
            let mediaInfo = {
                codec: 'unknown',
                streamInfo
            };

            sink.initializeForFirstUse(mediaInfo)
                .then(() => {
                    done(new Error('Should reject creation'));
                })
                .catch(() => {
                    done();
                });
        });
    });

    describe('Method removeSourceBuffer', function () {
        it('should remove a created buffer', function (done) {
            let mediaInfo = {
                codec: 'video/webm; codecs="vp8, vorbis"',
                streamInfo
            };

            sink.initializeForFirstUse(mediaInfo)
                .then(() => {
                    expect(mediaSource.buffers).to.have.lengthOf(1);
                    sink.reset();
                    expect(mediaSource.buffers).to.have.lengthOf(0);
                    done();
                })
                .catch((e) => {
                    done(e);
                });
        });
    });

    describe('Method getAllBufferRanges', function () {
        let buffer;

        beforeEach(function (done) {
            let mediaInfo = {
                codec: 'video/webm; codecs="vp8, vorbis"',
                streamInfo
            };

            sink.initializeForFirstUse(mediaInfo)
                .then(() => {
                    expect(mediaSource.buffers).to.have.lengthOf(1);
                    buffer = mediaSource.buffers[0];
                    done();
                })
                .catch((e) => {
                    done(e);
                });
        });

        it('should return all range of buffered data', function () {
            buffer.addRange({
                start: 2,
                end: 5
            });
            buffer.addRange({
                start: 8,
                end: 9
            });
            buffer.addRange({
                start: 9,
                end: 11
            });
            let ranges = sink.getAllBufferRanges();
            expect(ranges.length).to.equal(3);
            expect(ranges.start(0)).to.equal(2);
            expect(ranges.end(0)).to.equal(5);
            expect(ranges.start(1)).to.equal(8);
            expect(ranges.end(1)).to.equal(9);
            expect(ranges.start(2)).to.equal(9);
            expect(ranges.end(2)).to.equal(11);
        });
    });

    describe('Method getTotalBufferedTime, read by the Dodge mock buffer', function () {
        let buffer;
        const settings = Settings(context).getInstance();

        beforeEach(function (done) {
            sink.initializeForFirstUse({ codec: 'video/webm; codecs="vp8, vorbis"', streamInfo })
                .then(() => {
                    buffer = mediaSource.buffers[0];
                    done();
                })
                .catch(done);
        });

        afterEach(function () {
            settings.reset();
        });

        it('sums disjoint ranges', function () {
            buffer.addRange({ start: 0, end: 10 });
            buffer.addRange({ start: 14, end: 20 });
            expect(sink.getTotalBufferedTime()).to.be.closeTo(16, 1e-9);
        });

        it('counts a gap the gap controller will jump as buffered', function () {
            buffer.addRange({ start: 0, end: 10 });
            buffer.addRange({ start: 10.12, end: 20 });
            expect(sink.getTotalBufferedTime()).to.be.closeTo(20, 1e-9);
        });

        it('counts a gap at smallGapLimit as buffered and a wider one as missing', function () {
            settings.update({ streaming: { gaps: { smallGapLimit: 1 } } });
            buffer.addRange({ start: 0, end: 10 });
            buffer.addRange({ start: 11, end: 20 });
            buffer.addRange({ start: 21.5, end: 30 });
            expect(sink.getTotalBufferedTime()).to.be.closeTo(28.5, 1e-9);
        });

        it('counts every gap as missing when gap jumping is off', function () {
            settings.update({ streaming: { gaps: { jumpGaps: false } } });
            buffer.addRange({ start: 0, end: 10 });
            buffer.addRange({ start: 10.12, end: 20 });
            expect(sink.getTotalBufferedTime()).to.be.closeTo(19.88, 1e-9);
        });
    });

    describe('Method append', function () {

        beforeEach(function (done) {
            let mediaInfo = {
                codec: 'video/webm; codecs="vp8, vorbis"',
                streamInfo
            };

            sink.initializeForFirstUse(mediaInfo)
                .then(() => {
                    expect(mediaSource.buffers).to.have.lengthOf(1);
                    done();
                })
                .catch((e) => {
                    done(e);
                });
        });

        it('should append data to buffer', function (done) {
            sink.append({ bytes: 'toto' })
                .then(() => {
                    expect(mediaSource.buffers[0].chunk).to.equal('toto');
                    done();
                })
                .catch((e) => {
                    done(e);
                });
        });

        it('should return an error if data to append is null or undefined', function (done) {
            sink.append()
                .then(() => {
                    done(new Error('Should reject append'));
                })
                .catch((e) => {
                    expect(e.error.code).to.equal(Errors.APPEND_ERROR_CODE);
                    expect(e.error.message).to.equal('chunk is not defined');
                    done();
                });

        });

    });

    describe('Method remove', function () {

        beforeEach(function (done) {
            let mediaInfo = {
                codec: 'video/webm; codecs="vp8, vorbis"',
                streamInfo
            };

            sink.initializeForFirstUse(mediaInfo)
                .then(() => {
                    expect(mediaSource.buffers).to.have.lengthOf(1);
                    done();
                })
                .catch((e) => {
                    done(e);
                });
        });

        it('should remove data from buffer', function (done) {
            sink.append({ bytes: 'toto' })
                .then(() => {
                    expect(mediaSource.buffers[0].chunk).to.equal('toto');
                    return sink.remove({ start: 0, end: 1 });
                })
                .then(() => {
                    expect(mediaSource.buffers[0].chunk).to.be.null; // jshint ignore:line
                    done();
                })
                .catch((e) => {
                    done(e);
                });
        });
    });

    describe('Method abort', function () {

        beforeEach(function (done) {
            let mediaInfo = {
                codec: 'video/webm; codecs="vp8, vorbis"',
                streamInfo
            };

            sink.initializeForFirstUse(mediaInfo)
                .then(() => {
                    expect(mediaSource.buffers).to.have.lengthOf(1);
                    done();
                })
                .catch((e) => {
                    done(e);
                });
        });

        it('should abort', function (done) {
            let buffer = mediaSource.buffers[0];

            expect(buffer.aborted).to.be.false;
            sink.abort()
                .then(() => {
                    expect(buffer.aborted).to.be.true;
                    done();
                })
                .catch((e) => {
                    done(e);
                });
        });

        it('should not abort if media source is not opened', function (done) {
            mediaSource.readyState = 'closed';
            let buffer = mediaSource.buffers[0];

            expect(buffer.aborted).to.be.false;
            sink.abort()
                .then(() => {
                    expect(buffer.aborted).to.be.false;
                    done();
                })
                .catch((e) => {
                    done(e);
                });
        });
    });

    describe('The measurement trace at the end of an update', function () {
        // A source switch or a reset detaches the MediaSource while an append may be under way. The browser then
        // removes the SourceBuffer, still ends its update with an updateend, which the sink's reset waits for behind
        // abort(), and throws on any read of its buffered ranges from the removal on.
        let buffer;
        let readsAfterRemoval;
        let reads;
        let fire;

        beforeEach(function (done) {
            readsAfterRemoval = 0;
            reads = 0;
            const addSourceBuffer = mediaSource.addSourceBuffer.bind(mediaSource);
            mediaSource.addSourceBuffer = function (codec) {
                const sourceBuffer = addSourceBuffer(codec);
                const listeners = {};
                const ranges = sourceBuffer.buffered;
                sourceBuffer.removed = false;
                sourceBuffer.addEventListener = (name, listener) => {
                    listeners[name] = listener;
                };
                sourceBuffer.removeEventListener = (name) => {
                    delete listeners[name];
                };
                fire = (name) => {
                    if (listeners[name]) {
                        listeners[name]({ target: sourceBuffer });
                    }
                };
                Object.defineProperty(sourceBuffer, 'buffered', {
                    get() {
                        if (sourceBuffer.removed) {
                            readsAfterRemoval++;
                            throw new Error('This SourceBuffer has been removed from the parent media source.');
                        }
                        reads++;
                        return ranges;
                    }
                });
                return sourceBuffer;
            };
            sink.initializeForFirstUse({ codec: 'video/webm; codecs="vp8, vorbis"', streamInfo })
                .then(() => {
                    buffer = mediaSource.buffers[0];
                    done();
                })
                .catch(done);
        });

        it('records the buffered time at the end of an update while the MediaSource is open', function (done) {
            sink.append({ bytes: new ArrayBuffer(8) }, { url: 'segment' })
                .then((result) => {
                    expect(result.trace).to.deep.equal([0, 4]);
                    done();
                })
                .catch(done);
            buffer.addRange({ start: 0, end: 4 });
            buffer.updating = false;
            fire('updateend');
        });

        // A text SourceBuffer without updateend events is looked at every 50 ms for the whole session, and dash.js's
        // removals end updates of their own: the trace is kept only for an append that waits for it.
        it('measures nothing, and keeps nothing, at the end of an update no append waits for', function () {
            for (let i = 0; i < 50; i++) {
                fire('updateend');
            }
            expect(reads).to.equal(0);
        });

        it('starts an append\'s trace from the buffered time when it is queued, after updates no append waited for', function (done) {
            buffer.addRange({ start: 0, end: 4 });
            fire('updateend');
            sink.append({ bytes: new ArrayBuffer(8) }, { url: 'segment' })
                .then((result) => {
                    expect(result.trace).to.deep.equal([4, 6]);
                    done();
                })
                .catch(done);
            buffer.addRange({ start: 4, end: 6 });
            buffer.updating = false;
            fire('updateend');
        });

        // An append the BufferController had chained can reach the sink once a detach has removed its SourceBuffer.
        it('reads nothing of a SourceBuffer a detach removed when an append is queued', function () {
            mediaSource.readyState = 'closed';
            buffer.removed = true;
            sink.append({ bytes: new ArrayBuffer(8) }, { url: 'segment' }).catch(() => {});
            expect(readsAfterRemoval).to.equal(0);
        });

        it('reads nothing of a SourceBuffer a detach removed during an update, and abort() settles', function (done) {
            buffer.updating = true;
            sink.abort()
                .then(() => {
                    expect(readsAfterRemoval).to.equal(0);
                    done();
                })
                .catch(done);
            mediaSource.readyState = 'closed';
            buffer.removed = true;
            buffer.updating = false;
            fire('updateend');
        });
    });

});
