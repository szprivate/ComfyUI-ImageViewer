"""Dependency records for files the viewer itself writes: Paint saves and exports, Comp renders and saves.

The Send to Image Viewer node records what a file was made from out of the ComfyUI graph that made it
(``provenance_write`` -> ``deps_graph.record``). Paint and Comp have no ComfyUI graph: they know the files
they read themselves (a Paint layer's picture, a Comp Read). This writes the SAME record through the same
code (``deps_graph._store``), so the Dependencies tab reads both alike:

* ``provenance.deps`` in each output's sidecar (``agent_metadata/<name>.agenty.json``):
  ``{"v", "kind", "pass_class", "params", "inputs": [{"path", "fp", "node", "input"}]}``;
* the output in each input's ``agent_metadata/<input>.derived.json``.

``kind`` is ``"paint"`` or ``"comp"``; ``pass_class`` is what the Dependencies tab writes on the edge
("Paint", "Comp Write1" ...); ``node`` names the layer / node that read the file, ``input`` what it was
(``layer``, ``document``, ``read``, ``comp`` ...).

A sequence: every frame gets the sidecar (up to ``MAX_FILES``), only the first frame is put into the
inputs' ``.derived.json`` - a 1000-frame render would otherwise push everything else out of an input's
list (it keeps its newest 500). A sequence read as an input is named by its first frame on disk.

Best effort: nothing in here raises into a save or a render.
"""
from __future__ import annotations

import os
import time

try:
    from . import deps_graph as dg
except ImportError:  # loaded on its own (tests)
    import deps_graph as dg  # type: ignore[no-redef]

MAX_FILES = 512


def _input(path, node="", what=""):
    p = os.path.abspath(str(path))
    return {"path": p, "fp": dg.fingerprint(p), "node": str(node or ""), "input": str(what or "")}


def clean_inputs(inputs, outputs=()):
    """``[{"path", "node", "input"}]`` (or plain paths) -> the record's ``inputs``: existing files only, each
    once, never one of *outputs* itself."""
    outs = {os.path.normcase(os.path.abspath(str(o))) for o in outputs or () if o}
    seen, out = set(), []
    for i in inputs or []:
        if isinstance(i, dict):
            p, node, what = i.get("path"), i.get("node"), i.get("input")
        else:
            p, node, what = i, "", ""
        if not p or not isinstance(p, str):
            continue
        p = os.path.abspath(p)
        key = os.path.normcase(p)
        if key in seen or key in outs or not os.path.isfile(p):
            continue
        seen.add(key)
        out.append(_input(p, node, what))
    return out


def record(outputs, inputs, kind, label="", params=None, created=""):
    """Write the dependency record of every file of *outputs* (the files one save / render wrote, in order:
    a sequence's frames, a film, a picture): made from *inputs*. Returns how many files got a record."""
    try:
        files = []
        for o in outputs or []:
            o = os.path.abspath(str(o or ""))
            if o and o not in files and os.path.isfile(o):
                files.append(o)
        if not files:
            return 0
        deps = {"v": dg.VERSION, "kind": str(kind or ""), "pass_class": str(label or ""),
                "params": dict(params or {}), "inputs": clean_inputs(inputs, files)}
        created = created or time.strftime("%Y-%m-%dT%H:%M:%S")
        done = 0
        for n, path in enumerate(files[:MAX_FILES]):
            try:
                if n == 0:
                    dg._store(path, deps, created=created)  # noqa: SLF001 - the one writer, so the formats agree
                else:                                       # later frames: the sidecar, not the inputs' lists
                    with dg.pv.SIDECAR_LOCK:
                        sc = dg.pv.sidecar_path(path)
                        doc = dg.pv._read_json(sc) if sc.is_file() else None  # noqa: SLF001
                        doc = doc if isinstance(doc, dict) else {}
                        prov = doc.get("provenance") if isinstance(doc.get("provenance"), dict) else {}
                        prov["deps"] = deps
                        doc["provenance"] = prov
                        dg.pv.write_json(sc, doc)
                done += 1
            except Exception:  # noqa: BLE001 - a read-only folder: the others still get theirs
                continue
        return done
    except Exception:  # noqa: BLE001 - never worth failing a save
        return 0


def first_frame(path):
    """A sequence pattern (``plate.####.exr``, ``%04d``) -> its first frame on disk; anything else as it is."""
    try:
        try:
            from . import comp_io
        except ImportError:
            import comp_io  # type: ignore[no-redef]
        if path and comp_io.is_sequence(path):
            nums = comp_io.sequence_numbers(path)
            return comp_io.frame_path(path, nums[0]) if nums else ""
    except Exception:  # noqa: BLE001
        return path
    return path
