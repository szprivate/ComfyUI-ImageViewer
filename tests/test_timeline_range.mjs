// The Timeline's in / out and a Mac's Ctrl-click (imageViewer_timelineRange.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { isMacLike, isLeftPress, isCtrlClickMenu, rangeWithMark, rangeWithoutMark, frameAtX } from "../js/imageViewer_timelineRange.js";

test("a Mac is told by its platform or its user agent", () => {
    assert.equal(isMacLike({ platform: "MacIntel" }), true);
    assert.equal(isMacLike({ platform: "", userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5)" }), true);
    assert.equal(isMacLike({ userAgentData: { platform: "macOS" } }), true);
    assert.equal(isMacLike({ platform: "Win32", userAgent: "Windows NT 10.0" }), false);
    assert.equal(isMacLike(null), false);
});

test("a Ctrl-click reported as the second button is a left press on a Mac only", () => {
    assert.equal(isLeftPress({ button: 0 }, false), true);
    assert.equal(isLeftPress({ button: 2, ctrlKey: true }, true), true);
    assert.equal(isLeftPress({ button: 2, ctrlKey: true }, false), false);
    assert.equal(isLeftPress({ button: 2 }, true), false);
});

test("the menu after a Ctrl press on a Mac is that press's", () => {
    assert.equal(isCtrlClickMenu({ ctrlKey: true }, 100, 120, true), true);
    assert.equal(isCtrlClickMenu({ ctrlKey: true }, 100, 120, false), false);   // not a Mac
    assert.equal(isCtrlClickMenu({ ctrlKey: false }, 100, 120, true), false);   // a right click
    assert.equal(isCtrlClickMenu({ ctrlKey: true }, 0, 120, true), false);      // no Ctrl press before
    assert.equal(isCtrlClickMenu({ ctrlKey: true }, 100, 5000, true), false);   // long ago
});

test("an in or an out is set, the other end pushed along", () => {
    assert.deepEqual(rangeWithMark(null, "in", 10, 0, 50), { start: 10, end: 50 });
    assert.deepEqual(rangeWithMark(null, "out", 20, 0, 50), { start: 0, end: 20 });
    assert.deepEqual(rangeWithMark({ start: 10, end: 20 }, "in", 30, 0, 50), { start: 30, end: 30 });
    assert.deepEqual(rangeWithMark({ start: 10, end: 20 }, "out", 5, 0, 50), { start: 5, end: 5 });
    assert.deepEqual(rangeWithMark({ start: 10, end: 20 }, "out", 99, 0, 50), { start: 10, end: 50 });
    assert.deepEqual(rangeWithMark(null, "in", 3, 5, 50), { start: 5, end: 50 });
});

test("clearing an end takes it back to the bounds, nothing marked is no range", () => {
    assert.deepEqual(rangeWithoutMark({ start: 10, end: 20 }, "in", 0, 50), { start: 0, end: 20 });
    assert.deepEqual(rangeWithoutMark({ start: 10, end: 20 }, "out", 0, 50), { start: 10, end: 50 });
    assert.equal(rangeWithoutMark({ start: 10, end: 50 }, "in", 0, 50), null);
    assert.equal(rangeWithoutMark(null, "in", 0, 50), null);
});

test("the frame under the pointer", () => {
    const rect = { left: 100, width: 200 };
    assert.equal(frameAtX(100, rect, 0, 40), 0);
    assert.equal(frameAtX(200, rect, 0, 40), 20);
    assert.equal(frameAtX(400, rect, 0, 40), 40);
    assert.equal(frameAtX(200, rect, 10, 30), 20);
});
