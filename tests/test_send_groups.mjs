// Send to Image Viewer's groups and its save-in-the-shot path (js/imageViewer_sendGroups.js).
// Run: node --test tests/test_send_groups.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { displayOrder, toDisplayValues, toDefinitionValues, groupRows, shotOf, contextPrefix } from "../js/imageViewer_sendGroups.js";
import { stateContextFromNodes } from "../js/imageViewer_stateContext.js";

// The widgets in the order the server defines them (src/nodes.py ImageViewerSend.INPUT_TYPES).
const DEF = ["tab_name", "save_to_output", "file_format", "fps", "filename_prefix", "is_sequence",
             "first_frame_number", "padding", "bit_depth", "compression", "quality", "compress_level",
             "codec", "group", "label", "alpha", "destutter", "destutter_sensitivity",
             "save_in_context", "path_key", "version", "suffix"];

test("the widgets are shown group by group", () => {
    const shown = displayOrder(DEF);
    assert.deepEqual(shown.slice(0, 3), ["group", "label", "tab_name"]);
    assert.deepEqual(shown.slice(3, 10), ["save_to_output", "file_format", "save_in_context", "path_key",
                                          "version", "suffix", "filename_prefix"]);
    assert.deepEqual(shown.slice(-2), ["destutter", "destutter_sensitivity"]);
    assert.equal(shown.length, DEF.length);
    // A widget no group knows (added on the server later) is kept, at the end.
    assert.equal(displayOrder([...DEF, "new_thing"]).at(-1), "new_thing");
});

test("values go to the shown order and back unchanged", () => {
    const vals = DEF.map((n, i) => `${n}=${i}`);
    const shown = displayOrder(DEF);
    const disp = toDisplayValues(vals, DEF, shown);
    shown.forEach((n, i) => assert.equal(disp[i], `${n}=${DEF.indexOf(n)}`));
    assert.deepEqual(toDefinitionValues(disp, shown, DEF), vals);
});

test("an older workflow holding fewer values leaves the rest as holes, not shifted", () => {
    const old = DEF.slice(0, 16).map((n) => `${n}!`);           // before destutter and the shot
    const shown = displayOrder(DEF);
    const disp = toDisplayValues(old, DEF, shown);
    assert.equal(disp[shown.indexOf("group")], "group!");
    assert.equal(disp[shown.indexOf("filename_prefix")], "filename_prefix!");
    assert.equal(disp[shown.indexOf("path_key")], undefined);
    assert.equal(disp[shown.indexOf("destutter")], undefined);
});

test("the panel's groups hold only the rows shown", () => {
    const g = groupRows(["label", "save_to_output", "destutter", "odd"]);
    assert.deepEqual(g.map((x) => x.key), ["viewer", "save", "destutter", ""]);
    assert.deepEqual(g[1].names, ["save_to_output"]);
});

test("the shot's path is the one the studio's Get Path nodes build", () => {
    const ayon = stateContextFromNodes([{ type: "AYON Context", mode: 0, widgets: { ayon_context_info: JSON.stringify({
        context: {}, instances: [{ folderPath: "/03_sequences/spec/spec_0210", task: "comp", active: true }] }) } }]);
    const shot = shotOf(ayon);
    assert.deepEqual(shot, { sequence: "spec", shot: "spec_0210" });
    assert.equal(contextPrefix(shot), "spec/spec_0210/images/v001/spec_0210_v001_");
    assert.equal(contextPrefix(shot, { film: true, version: 12 }), "spec/spec_0210/videos/v012/spec_0210_v012_");
    assert.equal(contextPrefix(shot, { key: "pathMatte", suffix: "hero" }), "spec/spec_0210/mattes/v001/spec_0210_v001_hero");
    assert.equal(contextPrefix(shot, { sequence: true }), "spec/spec_0210/images/v001/spec_0210_v001");
    assert.equal(contextPrefix(shot, { key: "pathRoot" }), "spec/spec_0210/spec_0210_v001");
    const ours = stateContextFromNodes([{ type: "AgentYContext", mode: 0, widgets: { sequence: "SEQ", shot: "SH010" } }]);
    assert.equal(contextPrefix(shotOf(ours)), "SEQ/SH010/images/v001/sh010_v001_");
    assert.equal(contextPrefix(null), "");
});
