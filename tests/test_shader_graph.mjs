import test from "node:test";
import assert from "node:assert/strict";
import { initialGraph, linkSockets, validGraph, displayColor } from "../js/imageViewer_shaderGraph.js";
import { parseScene, serializeScene } from "../js/imageViewer_scene3d.js";

test("shader links replace inputs and reject cycles without losing connections", () => {
    const graph = initialGraph({color:"#3a6844"});
    assert.equal(displayColor(graph.nodes[0].values["Base Color"]), "#3a6844");
    graph.nodes.push({id:3, kind:"TexNoise", x:1, y:2});
    for (const output of ["Fac","Color"]) linkSockets(graph,3,output,1,"Base Color");
    assert.throws(() => linkSockets(graph,1,"BSDF",3,"Vector"), /cycle/);
    assert.deepEqual(graph.links[1],[3,"Color",1,"Base Color"]);
    assert.equal(graph.links.length,2);
    assert.ok(validGraph(graph));
    const scene = {items:[{kind:"primitive", id:"box", blenderGraph:graph}]};
    assert.deepEqual(parseScene(serializeScene(scene)).items[0].blenderGraph,graph);
    graph.nodes.push(graph.nodes[0]);
    assert.ok(!validGraph(graph));
});
