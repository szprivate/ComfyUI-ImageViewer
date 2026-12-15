// node --test tests/test_splat_train.mjs
import test from "node:test";
import assert from "node:assert/strict";
import * as T from "../js/imageViewer_splatTrainData.js";

test("picture sets come first, with their counts", () => {
  const rows = T.pictureSetOptions([
    { name: "cat", kind: "character", included: 20, updated: 5 },
    { name: "hall", kind: "scene", included: 1, updated: 1 },
    { name: "yard", kind: "scene", included: 60, updated: 3 },
    { kind: "scene" },
  ]);
  assert.deepEqual(rows.map((r) => r.value), ["yard", "hall", "cat"]);
  assert.equal(rows[1].label, "hall — 1 picture");
  assert.match(rows[2].label, /character dataset/);
  assert.equal(rows[0].scene, true);
});

test("the request", () => {
  assert.match(T.buildSplatRequest({}).error, /Pick the Dataset/);
  assert.match(T.buildSplatRequest({ dataset: "hall", count: 3 }).error, /at least 8/);
  assert.deepEqual(T.buildSplatRequest({ dataset: "hall", name: " my hall! ", quality: "quick", maxSplats: "1000000", shiny: false, count: 40 }),
    { dataset: "hall", name: "my_hall", quality: "quick", max_splats: 1000000, sh_degree: 0 });
  assert.equal(T.buildSplatRequest({ dataset: "hall", name: "///" }).name, "hall");
  assert.equal(T.buildSplatRequest({ dataset: "hall", quality: "x" }).quality, "full");
});

test("progress: cameras first, then the steps", () => {
  const a = T.splatProgress({ state: "running", stage: "posing", phase: "Matching the pictures (every pair)", elapsed: 65 });
  assert.equal(a.fraction, 0.05);
  assert.equal(a.text, "Matching the pictures (every pair)… (1:05)");
  assert.match(T.splatProgress({ state: "running", stage: "starting", phase: "Starting" }).text, /^Finding the cameras/);
  const b = T.splatProgress({ state: "running", stage: "training", step: 15000, steps: 30000, eta_s: 600 });
  assert.equal(b.fraction, 0.15 + 0.85 * 0.5);
  assert.match(b.text, /step 15,000 of 30,000, about 10:00 left/);
  assert.equal(T.splatProgress({ state: "done", splats: 1234567 }).fraction, 1);
  assert.equal(T.splatProgress({ state: "error", message: "pycolmap is not installed" }).text, "pycolmap is not installed");
  assert.equal(T.splatProgress({ state: "stopped" }).text, "Stopped.");
});

test("on the Farm", () => {
  assert.equal(T.buildSplatRequest({ dataset: "hall", count: 40 }).where, undefined);
  assert.equal(T.buildSplatRequest({ dataset: "hall", count: 40, where: "farm" }).where, "farm");
  const up = T.splatProgress({ state: "running", stage: "uploading", phase: "Sending 30 MB of pictures to vast-1" });
  assert.equal(up.fraction, 0.12);
  assert.match(up.text, /^Sending 30 MB of pictures to vast-1…/);
  assert.match(T.splatProgress({ state: "running", stage: "training", step: 1, steps: 2, where: "farm" }).text,
               /^Training the splat on the Farm: step 1 of 2/);
});
