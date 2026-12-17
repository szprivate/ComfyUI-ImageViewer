// Playback speed (issue #379): which frame playback shows after n frames of time.
import test from "node:test";
import assert from "node:assert/strict";
import { frameAfter, cleanSpeed, speedFactor } from "../js/imageViewer_playSpeed.js";

test("speeds", () => {
    assert.equal(cleanSpeed("every"), "every");
    assert.equal(cleanSpeed("bogus"), "1");
    assert.equal(speedFactor("0.5"), 0.5);
    assert.equal(speedFactor("every"), null);
});

test("loop wraps, forwards and back", () => {
    assert.equal(frameAfter(3, 8, 0, 9, "loop").frame, 1);
    assert.equal(frameAfter(3, 1, 0, 9, "loop", -1).frame, 8);
    assert.equal(frameAfter(25, 0, 0, 9, "loop").frame, 5);
});

test("once stops at the end", () => {
    assert.deepEqual(frameAfter(4, 7, 0, 9, "once"), { frame: 9, dir: 1, ended: true });
    assert.deepEqual(frameAfter(2, 7, 0, 9, "once"), { frame: 9, dir: 1, ended: false });
});

test("ping-pong turns at the ends", () => {
    const seq = Array.from({ length: 12 }, (_, n) => frameAfter(n, 0, 0, 4, "ping-pong").frame);
    assert.deepEqual(seq, [0, 1, 2, 3, 4, 3, 2, 1, 0, 1, 2, 3]);
    assert.equal(frameAfter(2, 3, 0, 4, "ping-pong", -1).frame, 1);
});
