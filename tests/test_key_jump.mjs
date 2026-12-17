// Next / previous key (imageViewer_keyJump.js) and the keys of several items (imageViewer_scene3d.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { keyJumpTarget } from "../js/imageViewer_keyJump.js";
import * as S from "../js/imageViewer_scene3d.js";

test("the next and the previous key from the playhead", () => {
    const keys = [1, 10, 20];
    assert.equal(keyJumpTarget(keys, 0, 1), 1);
    assert.equal(keyJumpTarget(keys, 10, 1), 20);
    assert.equal(keyJumpTarget(keys, 12.4, 1), 20);
    assert.equal(keyJumpTarget(keys, 20, 1), null);
    assert.equal(keyJumpTarget(keys, 10, -1), 1);
    assert.equal(keyJumpTarget(keys, 1, -1), null);
    assert.equal(keyJumpTarget([], 5, 1), null);
});

test("the keys of several items are put together", () => {
    const a = S.makeModelItem({ filename: "a.glb" }, "a");
    const b = S.makeModelItem({ filename: "b.glb" }, "b");
    S.setKeyframe(a, "position", 5, [0, 0, 0]);
    S.setKeyframe(a, "position", 30, [1, 0, 0]);
    S.setKeyframe(b, "rotation", 12, [0, 90, 0]);
    S.setKeyframe(b, "position", 30, [0, 1, 0]);
    assert.deepEqual(S.keyframesOfItems([a, b]), [5, 12, 30]);
    assert.deepEqual(S.keyframesOfItems([b]), [12, 30]);
    assert.deepEqual(S.keyframesOfItems([]), []);
});
