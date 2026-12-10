// Which context the viewer's saved state belongs to (js/imageViewer_stateContext.js).
// Run: node --test tests/test_state_context.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { stateContextFromNodes, contextQuery, contextStorageKey, stateHasContent } from "../js/imageViewer_stateContext.js";

// What the AYON add-on writes into an "AYON Context" node (as in agentY's tests/test_output_context.py).
const ayonInfo = (extra = {}) => JSON.stringify({
    context: { publish_attributes: {} },
    instances: [{ productType: "image", folderPath: "/03_sequences/spec/spec_0210", task: "comp", active: true, ...extra }],
    containers: [],
});
const AYON = { type: "AYON Context", mode: 0, widgets: { ayon_context_info: ayonInfo() } };
const OURS = { type: "AgentYContext", mode: 0, widgets: { sequence: "characters", shot: "male lead" } };

test("no context node: the shared state", () => {
    assert.equal(stateContextFromNodes([{ type: "KSampler", widgets: { seed: 1 } }]), null);
    assert.equal(stateContextFromNodes([{ type: "AYON Context", widgets: { ayon_context_info: "" } }]), null);
    assert.equal(stateContextFromNodes([{ type: "AgentYContext", widgets: { sequence: " ", shot: "" } }]), null);
    assert.equal(contextQuery(null), "");
    assert.equal(contextStorageKey("k", null), "k");
});

test("the agentY context node names sequence and shot", () => {
    const c = stateContextFromNodes([OURS]);
    assert.equal(c.key, "agenty:characters|male lead");
    assert.equal(c.label, "characters / male lead");
    assert.equal(contextQuery(c), "?context=agenty%3Acharacters%7Cmale%20lead");
    assert.equal(contextStorageKey("k", c), "k:ctx:agenty:characters|male lead");
});

test("an AYON context wins and carries folder and task (and a project where it has one)", () => {
    const c = stateContextFromNodes([OURS, AYON]);
    assert.equal(c.source, "AYON Context");
    assert.equal(c.key, "ayon:|/03_sequences/spec/spec_0210|comp");
    assert.equal(c.label, "spec / spec_0210 · comp");
    const p = stateContextFromNodes([{ ...AYON, widgets: { ayon_context_info: ayonInfo({ projectName: "promo", task: { name: "lighting" } }) } }]);
    assert.equal(p.key, "ayon:promo|/03_sequences/spec/spec_0210|lighting");
});

test("a muted or bypassed node names nothing", () => {
    assert.equal(stateContextFromNodes([{ ...OURS, mode: 4 }]), null);
    assert.equal(stateContextFromNodes([{ ...AYON, mode: 2 }, OURS]).key, "agenty:characters|male lead");
});

test("whether a state holds anything", () => {
    assert.equal(stateHasContent(null), false);
    assert.equal(stateHasContent({ history: { all: [] }, allTabs: {} }), false);
    assert.equal(stateHasContent({ history: { all: [[{}]] } }), true);
});
