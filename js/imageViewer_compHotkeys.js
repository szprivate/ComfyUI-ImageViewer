// Single-key node hotkeys for the Comp node graph: a letter drops a node in, wired under the selected one
// (or at the pointer when nothing is selected) exactly as the Tab list does. Pure: imports nothing, so any
// script may import it while loading. Tests: tests/test_comp_hotkeys.mjs.

/** The table: key (a letter, as printed), shift, the node type, and what the overlay calls it. */
export const NODE_KEYS = [
    { key: "r", type: "read" },
    { key: "w", type: "write" },
    { key: "m", type: "merge" },
    { key: "k", type: "copy" },
    { key: "h", type: "shuffle" },
    { key: "t", type: "transform" },
    { key: "r", shift: true, type: "reformat" },
    { key: "x", type: "crop" },
    { key: "c", type: "colorcorrect" },
    { key: "g", type: "grade" },
    { key: "b", type: "blur" },
    { key: "z", type: "defocus" },
    { key: "o", type: "roto" },
    { key: "p", type: "paint" },
    { key: "k", shift: true, type: "keyer" },
    { key: "t", shift: true, type: "tracker" },
    { key: "c", shift: true, type: "cornerpin" },
    { key: "l", type: "lensdistortion" },
];

/** The graph's other single keys (not nodes), for the overlay. Kept here so the list stays in one place. */
export const GRAPH_KEYS = [
    ["Tab", "Add a node by name"],
    ["?", "This list"],
    ["1", "View the selected node"],
    ["D", "Disable / enable"],
    ["Del", "Delete"],
    ["F", "Frame all"],
    [".", "Dot"],
    ["Shift+X", "Swap inputs 1 and 2"],
    ["Shift+B", "Backdrop"],
    ["Shift+G", "Show the grid"],
    ["S", "Snap to the grid"],
    ["A (hold)", "Lay out by dragging"],
    ["Y (hold)", "Cut wires by stroking"],
    ["Ctrl+D", "Duplicate"],
    ["Ctrl+G", "Group (Ctrl+Shift+G takes it apart)"],
    ["Ctrl+drag", "Move a node with everything above it"],
    ["Shift+drag", "Select with a box"],
];

/** "Shift+R" / "M": how a row of NODE_KEYS is written. */
export function keyLabel(row) {
    return (row.shift ? "Shift+" : "") + row.key.toUpperCase();
}

/**
 * The node type a key press asks for, or null. Only a bare letter (Shift allowed): Ctrl, Cmd and Alt belong to
 * other commands. ``types`` (optional) is the set of node types that exist; a row whose type is missing is skipped.
 */
export function nodeTypeForKey(e, types = null) {
    if (!e || e.ctrlKey || e.metaKey || e.altKey) return null;
    const k = typeof e.key === "string" && e.key.length === 1 ? e.key.toLowerCase() : "";
    if (!k) return null;
    const shift = !!e.shiftKey;
    const row = NODE_KEYS.find((r) => r.key === k && !!r.shift === shift);
    if (!row || (types && !types[row.type])) return null;
    return row.type;
}

/** The key for a node type ("M", "Shift+R"), or "" when it has none. */
export function keyForType(type) {
    const row = NODE_KEYS.find((r) => r.type === type);
    return row ? keyLabel(row) : "";
}
