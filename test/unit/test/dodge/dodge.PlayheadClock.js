import { createPlayheadClock } from '../../../../src/dodge/playback/PlayheadClock.js';

import { expect } from 'chai';

// ************************************************************************
// TESTS
// ************************************************************************

// The playhead a player without holes would have. Times are wall-clock
// seconds and media seconds, so every expectation reads as a playback position.
describe('Dodge playhead clock', function () {
    let clock;

    beforeEach(function () {
        clock = createPlayheadClock();
    });

    it('has no time before playback starts', function () {
        expect(clock.getTime(100)).to.be.NaN; // jshint ignore:line
    });

    it('starts where playback starts and runs on the wall clock', function () {
        clock.play(100, 0.5);
        clock.setEnd('video', 30);
        expect(clock.getTime(100)).to.be.closeTo(0.5, 1e-9);
        expect(clock.getTime(103.25)).to.be.closeTo(3.75, 1e-9);
    });

    // A defended stream first says where its media ends at its first buffer level update after its first request, a
    // moment no plan sets: a few milliseconds after playback is asked for in Chrome and Firefox, tens where the page's
    // main thread was busy. Run until then, the clock kept that wait as a lead on every later level.
    it('stands where playback starts until a media type it waits for says where its media ends', function () {
        clock.play(100, 0);
        expect(clock.getTime(100.05)).to.be.closeTo(0, 1e-9);
        clock.setEnd('video', 0);
        clock.setEnd('audio', 0);
        expect(clock.getTime(100.3)).to.be.closeTo(0, 1e-9);
        clock.setEnd('video', 4);
        clock.setEnd('audio', 4);
        expect(clock.getTime(101.3)).to.be.closeTo(1, 1e-9);
    });

    // Under strictMode false an earlier period no plan covers plays before any defended stream reports.
    it('follows the real playhead it is given until a media type it waits for says where its media ends', function () {
        clock.play(100, 0);
        expect(clock.getTime(150, 50)).to.be.closeTo(50, 1e-9);
        expect(clock.getTime(150.5)).to.be.closeTo(50, 1e-9);
        clock.setEnd('video', 60);
        expect(clock.getTime(151, 40)).to.be.closeTo(50.5, 1e-9);
        expect(clock.getTime(152, 60)).to.be.closeTo(51.5, 1e-9);
    });

    it('stands so while only a media type the player does not play has said where its media ends', function () {
        clock = createPlayheadClock({ isWaitedFor: (type) => type !== 'text' });
        clock.play(100, 0);
        clock.setEnd('text', 10);
        expect(clock.getTime(102)).to.be.closeTo(0, 1e-9);
    });

    it('keeps its own time when playback resumes after a seek of the runtime\'s', function () {
        // A gap seek holds the real playhead about 0.15 s, and the element fires
        // playing again when it moves on, behind where it would be without the hole.
        clock.play(100, 0);
        clock.setEnd('video', 30);
        clock.play(102, 1.85);
        expect(clock.getTime(102)).to.be.closeTo(2, 1e-9);
        expect(clock.getTime(103)).to.be.closeTo(3, 1e-9);
    });

    it('stands still while paused and runs on from where it stopped', function () {
        clock.play(100, 0);
        clock.setEnd('video', 30);
        clock.pause(102);
        expect(clock.getTime(110)).to.be.closeTo(2, 1e-9);
        clock.play(110, 2);
        expect(clock.getTime(111)).to.be.closeTo(3, 1e-9);
    });

    // A player plays on without the media of a type it no longer plays, such as text switched off, whose end the
    // buffer override no longer reports: the clock stops waiting for it, and waits for it again once it plays.
    it('waits only for the media types the player plays', function () {
        let isTextPlayed = true;
        clock = createPlayheadClock({ isWaitedFor: (type) => type !== 'text' || isTextPlayed });
        clock.play(100, 0);
        clock.setEnd('video', 20);
        clock.setEnd('text', 2);
        expect(clock.getTime(105)).to.be.closeTo(2, 1e-9);
        isTextPlayed = false;
        expect(clock.getTime(106)).to.be.closeTo(3, 1e-9);
        expect(clock.getTime(110)).to.be.closeTo(7, 1e-9);
        isTextPlayed = true;
        clock.setEnd('text', 12);
        expect(clock.getTime(120)).to.be.closeTo(12, 1e-9);
    });

    it('waits where the buffer ends, and runs on from there once it grows', function () {
        clock.play(100, 0);
        clock.setEnd('video', 4);
        expect(clock.getTime(106)).to.be.closeTo(4, 1e-9);
        clock.setEnd('video', 8);
        expect(clock.getTime(107)).to.be.closeTo(5, 1e-9);
    });

    it('waits at the lowest end any media type reports', function () {
        clock.play(100, 0);
        clock.setEnd('video', 8);
        clock.setEnd('audio', 3);
        expect(clock.getTime(110)).to.be.closeTo(3, 1e-9);
    });

    it('never runs back when an end is reported below it', function () {
        clock.play(100, 0);
        clock.setEnd('audio', 20);
        expect(clock.getTime(105)).to.be.closeTo(5, 1e-9);
        clock.setEnd('video', 4);
        expect(clock.getTime(106)).to.be.closeTo(5, 1e-9);
    });

    it('runs at the playback rate', function () {
        clock.play(100, 0);
        clock.setEnd('video', 30);
        clock.setRate(102, 2);
        expect(clock.getTime(103)).to.be.closeTo(4, 1e-9);
    });

    it('forgets everything on a new source, and starts again where playback resumes', function () {
        clock.play(100, 0);
        clock.setEnd('video', 4);
        clock.forget();
        expect(clock.getTime(105)).to.be.NaN; // jshint ignore:line
        clock.play(105, 60);
        expect(clock.getTime(106)).to.be.closeTo(60, 1e-9);
        clock.setEnd('video', 64);
        expect(clock.getTime(107)).to.be.closeTo(61, 1e-9);
    });

    // The element plays again once a member's own appends of the target's segment are in; the release
    // that brings it is a moment the plan sets (PACE-11).
    it('goes to the target of a seek of the viewer\'s at once, and waits there for media past it', function () {
        clock.play(100, 0);
        clock.setEnd('video', 20);
        clock.setEnd('audio', 20);
        clock.seek(105, 60);
        expect(clock.getTime(105)).to.be.closeTo(60, 1e-9);
        expect(clock.getTime(106)).to.be.closeTo(60, 1e-9);
        clock.setEnd('video', 62);
        clock.setEnd('audio', 62);
        // The element starts playing later, at 106.4; the clock runs from the reports, and play() leaves it.
        clock.play(106.4, 60);
        expect(clock.getTime(107)).to.be.closeTo(61, 1e-9);
    });

    it('goes back to the target of a seek of the viewer\'s behind it', function () {
        clock.play(100, 0);
        clock.setEnd('video', 20);
        clock.seek(110, 2);
        clock.setEnd('video', 6);
        expect(clock.getTime(111)).to.be.closeTo(3, 1e-9);
    });

    it('stays paused through a seek of the viewer\'s made while paused', function () {
        clock.play(100, 0);
        clock.setEnd('video', 20);
        clock.pause(101);
        clock.seek(102, 60);
        clock.setEnd('video', 64);
        expect(clock.getTime(105)).to.be.closeTo(60, 1e-9);
        clock.play(105, 60);
        expect(clock.getTime(106)).to.be.closeTo(61, 1e-9);
    });

    // Until the element plays again, the decoder has read nothing where the clock stands (PACE-11, SW-7).
    it('is under way once playback starts, and after a seek of the viewer\'s again only once it resumes', function () {
        expect(clock.isUnderWay()).to.be.false; // jshint ignore:line
        clock.play(100, 0);
        expect(clock.isUnderWay()).to.be.true; // jshint ignore:line
        clock.seek(101, 60);
        expect(clock.isUnderWay()).to.be.false; // jshint ignore:line
        expect(clock.getTime(101)).to.be.closeTo(60, 1e-9);
        clock.play(102, 60);
        expect(clock.isUnderWay()).to.be.true; // jshint ignore:line
        clock.forget();
        expect(clock.isUnderWay()).to.be.false; // jshint ignore:line
    });

    it('has no time after a seek before playback starts, and starts where playback is asked for', function () {
        clock.seek(100, 30);
        expect(clock.getTime(101)).to.be.NaN; // jshint ignore:line
        clock.play(101, 30);
        clock.setEnd('video', 40);
        expect(clock.getTime(102)).to.be.closeTo(31, 1e-9);
    });

    // An end reported before then is of media the seek may clear: kept, it would hold the clock at the target.
    it('forgets the ends reported before a seek made before playback starts', function () {
        clock.setEnd('audio', 20);
        clock.seek(100, 30);
        clock.play(101, 30);
        clock.setEnd('video', 40);
        expect(clock.getTime(102)).to.be.closeTo(31, 1e-9);
    });

    // A defended stream's end waits until the clock gets to the end of the plan (END-12): where this stream's media
    // and its mock buffer end, or where the clock stops for want of another media type's media, whichever comes first.
    describe('the wall time until it stops', function () {
        it('does not count before playback starts', function () {
            expect(clock.getSecondsToStop(20, 100)).to.equal(Infinity);
        });

        it('does not count before a media type it waits for says where its media ends', function () {
            clock.play(100, 0);
            expect(clock.getSecondsToStop(20, 101)).to.equal(Infinity);
        });

        it('is the time to the target at the playback rate', function () {
            clock.play(100, 0);
            clock.setEnd('video', 30);
            expect(clock.getSecondsToStop(20, 105)).to.be.closeTo(15, 1e-9);
            clock.setRate(105, 2);
            expect(clock.getSecondsToStop(20, 105)).to.be.closeTo(7.5, 1e-9);
        });

        it('is the time to the lowest buffered end where that comes before the target', function () {
            clock.play(100, 0);
            clock.setEnd('video', 20);
            clock.setEnd('audio', 12);
            expect(clock.getSecondsToStop(20, 104)).to.be.closeTo(8, 1e-9);
            expect(clock.getSecondsToStop(20, 115)).to.equal(0);
        });

        it('is 0 once the clock is at the target', function () {
            clock.play(100, 0);
            clock.setEnd('video', 20);
            expect(clock.getSecondsToStop(20, 125)).to.equal(0);
        });

        it('does not count while paused short of the target, and is 0 while paused at it', function () {
            clock.play(100, 0);
            clock.setEnd('video', 20);
            clock.pause(105);
            expect(clock.getSecondsToStop(20, 110)).to.equal(Infinity);
            clock.play(110, 5);
            expect(clock.getSecondsToStop(20, 110)).to.be.closeTo(15, 1e-9);
            clock.pause(126);
            expect(clock.getSecondsToStop(20, 130)).to.equal(0);
        });

        // After a seek of the viewer's the clock waits at the target until a media type reports media past it; the
        // buffered ends it knew are the target's until then.
        it('does not count while the clock waits at the target of a seek of the viewer\'s for media', function () {
            clock.play(100, 0);
            clock.setEnd('video', 20);
            clock.seek(102, 10);
            expect(clock.getSecondsToStop(20, 103)).to.equal(Infinity);
            clock.setEnd('video', 20);
            expect(clock.getSecondsToStop(20, 103)).to.be.closeTo(10, 1e-9);
        });

        it('is 0 where a seek of the viewer\'s takes the clock to the target or past it', function () {
            clock.play(100, 0);
            clock.setEnd('video', 20);
            clock.seek(102, 20.5);
            expect(clock.getSecondsToStop(20, 103)).to.equal(0);
        });
    });
});
