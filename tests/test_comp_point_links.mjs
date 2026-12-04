// Links between 2D points of Comp nodes (Sebastian 2026-12-04: a PhysicalFlare's light linked to a tracker did not
// follow it - a Transform's translate / pivot are fractions of the comp, every other point pixels). compModel's
// pointUnit / linkTerms / linkOutputs and compExpr's linkExpr / parseLink, as the editor's Link button uses them.
import test from "node:test";
import assert from "node:assert/strict";
import * as C from "../js/imageViewer_compModel.js";
import * as E from "../js/imageViewer_compExpr.js";
import * as G from "../js/imageViewer_compGraph.js";

const W = 1920, H = 1080;
/** A comp with a Tracker following one point from (500, 400) on frame 0 to (600, 450) on frame 10. */
const tracked = () => {
    const c = C.newComp({ width: W, height: H, fps: 24, frames: 11 });
    const tr = C.addNode(c, C.makeNode(c, "tracker", { inputs: ["Background"] }));
    const keys = [];
    for (let f = 0; f <= 10; f++) keys.push([f, 500 + f * 10, 400 + f * 5]);
    tr.points = { points: [{ keys }, { keys: keys.map(([f, x, y]) => [f, x + 100, y]) }] };
    return { c, tr };
};
/** The editor's Link button, "the same" component for a vector: dst.p follows src.q from frame `now`. */
const link = (c, src, q, dst, p, now = 0) => {
    const flat = G.flattenComp(c);
    const s = C.nodeById(flat, src.id), d = C.nodeById(flat, dst.id);
    const sNow = C.linkValueAt(s, q, now), dNow = C.paramAt(d, p, now) || [0, 0];
    if (dst[p] === undefined || dst[p] === null) dst[p] = dNow;   // as the editor: a linked vector starts from a value
    dst.expr = { [p]: [0, 1].map((k) => {
        const lt = C.linkTerms(s, q, k, d, p, k, sNow[k], dNow[k], c.format, 1);
        return E.linkExpr(src.id, q, k, 1, lt.offset, lt.unit);
    }) };
};
const at = (c, n, p, f) => C.paramAt(C.nodeById(G.flattenComp(c), n.id), p, f).map((v) => Math.round(v * 1000) / 1000);

test("points know their unit: a Transform's translate and pivot are fractions of the comp, the rest pixels", () => {
    assert.equal(C.pointUnit("transform", "translate"), "comp");
    assert.equal(C.pointUnit("transform", "center"), "comp");
    assert.equal(C.pointUnit("transform", "scale"), null);
    for (const [t, p] of [["physflare", "position"], ["lensflare", "position"], ["lensflare", "ghost_dir"], ["crop", "topleft"],
        ["cornerpin", "to1"], ["cornerpin", "from4"], ["lensdistortion", "center"], ["zdefocus", "focal_point"], ["tracker", "track"]])
        assert.equal(C.pointUnit(t, p), "px", `${t}.${p}`);
    assert.ok(C.pointIsMove("transform", "translate") && !C.pointIsMove("transform", "center"));
});

test("a Tracker hands its points and their middle to links, frame by frame", () => {
    const { c, tr } = tracked();
    assert.deepEqual(Object.keys(C.linkOutputs(tr)), ["track", "point1", "point2"]);
    assert.deepEqual(C.linkValueAt(tr, "point1", 10), [600, 450]);
    assert.deepEqual(C.linkValueAt(tr, "track", 10), [650, 450]);
    assert.ok(C.linkables(tr).track);
    const fl = C.addNode(c, C.makeNode(c, "physflare", { inputs: [tr.id] }));
    link(c, tr, "point1", fl, "position");
    assert.deepEqual(fl.expr.position, [`${tr.id}.point1.x`, `${tr.id}.point1.y`]);
    assert.deepEqual(at(c, fl, "position", 10), [600, 450]);
});

test("a flare's light linked to a tracker's match-move Transform follows the tracked point", () => {
    const { c, tr } = tracked();
    const mm = C.bakeTrack(c, tr.id, "match-move");
    const fl = C.addNode(c, C.makeNode(c, "physflare", { inputs: [mm.id], position: [500, 400] }));
    link(c, mm, "translate", fl, "position");
    // Fractions of the comp times its size, and the light's own place kept as the offset.
    assert.deepEqual(fl.expr.position, [`${mm.id}.translate.x * width + 500`, `${mm.id}.translate.y * height + 400`]);
    assert.deepEqual(at(c, fl, "position", 0), [500, 400]);
    assert.deepEqual(at(c, fl, "position", 10), [600, 450]);
    // Read back by the Link row.
    assert.deepEqual(E.parseLink(fl.expr.position[0]), { node: mm.id, param: "translate", comp: 0, scale: 1, offset: 500, unit: "* width" });
    // Every other point does the same, e.g. a crop corner and a corner pin's corner.
    const crop = C.addNode(c, C.makeNode(c, "crop", { inputs: [mm.id], topleft: [100, 50] }));
    link(c, mm, "translate", crop, "topleft");
    assert.deepEqual(at(c, crop, "topleft", 10), [200, 100]);
});

test("a Transform's pivot and translate linked to a tracked point are fractions of the comp", () => {
    const { c, tr } = tracked();
    const t = C.addNode(c, C.makeNode(c, "transform", { inputs: [tr.id], center: [0.5, 0.5] }));
    link(c, tr, "point1", t, "center");   // a place to a place: on the point
    assert.deepEqual(at(c, t, "center", 10), [600 / W, 450 / H].map((v) => Math.round(v * 1000) / 1000));
    link(c, tr, "point1", t, "translate");   // a place to a move: the move from now
    assert.deepEqual(at(c, t, "translate", 0), [0, 0]);
    assert.deepEqual(at(c, t, "translate", 10), [100 / W, 50 / H].map((v) => Math.round(v * 1000) / 1000));
});
