import { createPlayheadClock } from '../../../../src/dodge/utils/PlayheadClock.js';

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
        expect(clock.getTime(100)).to.be.closeTo(0.5, 1e-9);
        expect(clock.getTime(103.25)).to.be.closeTo(3.75, 1e-9);
    });

    it('keeps its own time when playback resumes after a seek of the runtime\'s', function () {
        // A gap seek holds the real playhead about 0.15 s, and the element fires
        // playing again when it moves on, behind where it would be without the hole.
        clock.play(100, 0);
        clock.play(102, 1.85);
        expect(clock.getTime(102)).to.be.closeTo(2, 1e-9);
        expect(clock.getTime(103)).to.be.closeTo(3, 1e-9);
    });

    it('stands still while paused and runs on from where it stopped', function () {
        clock.play(100, 0);
        clock.pause(102);
        expect(clock.getTime(110)).to.be.closeTo(2, 1e-9);
        clock.play(110, 2);
        expect(clock.getTime(111)).to.be.closeTo(3, 1e-9);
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
        expect(clock.getTime(105)).to.be.closeTo(5, 1e-9);
        clock.setEnd('video', 4);
        expect(clock.getTime(106)).to.be.closeTo(5, 1e-9);
    });

    it('runs at the playback rate', function () {
        clock.play(100, 0);
        clock.setRate(102, 2);
        expect(clock.getTime(103)).to.be.closeTo(4, 1e-9);
    });

    // What a player whose media never ran out would have played: the trailing phase drains by it
    // (END-8), so a shorter member's level falls as a longer member's does, and not while paused.
    it('its run time goes on past the buffer ends, at the playback rate, and not while paused', function () {
        clock.play(100, 0);
        clock.setEnd('video', 1);
        expect(clock.getRunTime(102)).to.be.closeTo(2, 1e-9);
        expect(clock.getTime(102)).to.be.closeTo(1, 1e-9);
        clock.setRate(102, 2);
        expect(clock.getRunTime(103)).to.be.closeTo(4, 1e-9);
        clock.pause(103);
        expect(clock.getRunTime(110)).to.be.closeTo(4, 1e-9);
        clock.play(110, 1);
        expect(clock.getRunTime(111)).to.be.closeTo(6, 1e-9);
    });

    it('has run no time before playback starts, nor while forgotten', function () {
        expect(clock.getRunTime(100)).to.equal(0);
        clock.play(100, 0);
        clock.forget();
        expect(clock.getRunTime(105)).to.be.closeTo(0, 1e-9);
        clock.play(105, 60);
        expect(clock.getRunTime(106)).to.be.closeTo(1, 1e-9);
    });

    it('forgets everything on a new source, and starts again where playback resumes', function () {
        clock.play(100, 0);
        clock.setEnd('video', 4);
        clock.forget();
        expect(clock.getTime(105)).to.be.NaN; // jshint ignore:line
        clock.play(105, 60);
        expect(clock.getTime(107)).to.be.closeTo(62, 1e-9);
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

    it('keeps counting run time through a seek of the viewer\'s', function () {
        clock.play(100, 0);
        clock.setEnd('video', 20);
        clock.seek(101, 60);
        expect(clock.getRunTime(103)).to.be.closeTo(3, 1e-9);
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
        expect(clock.getTime(102)).to.be.closeTo(31, 1e-9);
    });
});
