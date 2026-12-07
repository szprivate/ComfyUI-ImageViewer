// node --test tests/test_scene_empty.mjs
// "An empty scene" = nothing but its default view cameras (scene3d.isEmptyScene): the first model into it is framed.
import test from "node:test";
import assert from "node:assert/strict";
import * as S from "../js/imageViewer_scene3d.js";

test("a scene holding only its default view cameras is empty", () => {
    const scene = S.seedDefaultCameras(S.makeScene());
    assert.ok(scene.items.length >= 4);
    assert.equal(S.isEmptyScene(scene), true);
    assert.equal(S.isEmptyScene({ items: [] }), true);
    assert.equal(S.isEmptyScene(null), true);
});

test("a model, a shape or a camera of one's own makes it not empty", () => {
    for (const item of [S.makeModelItem({ path: "/x/a.fbx" }, "a"), S.makePrimitiveItem("box", "Box"),
                        S.makeCameraItem("shotCam")]) {
        const scene = S.seedDefaultCameras(S.makeScene());
        scene.items.push(item);
        assert.equal(S.isEmptyScene(scene), false, item.kind);
    }
});
