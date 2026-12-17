import test from "node:test";
import assert from "node:assert/strict";

// The mixin imports the scene model only, so it loads under node.
const { unwrapAngles } = await import("../js/imageViewer_previzWalkRecord.js");

test("a recorded turn keeps going past 180 degrees instead of jumping back", () => {
    assert.deepEqual(unwrapAngles(null, [10, 20, 30]), [10, 20, 30]);
    assert.deepEqual(unwrapAngles([0, 175, 0], [0, -178, 0]), [0, 182, 0]);
    assert.deepEqual(unwrapAngles([0, 539, 0], [0, 175, 0]), [0, 535, 0]);
    assert.deepEqual(unwrapAngles([0, -170, 0], [0, 170, 0]), [0, -190, 0]);
});
