// Portable node IDs and Blender socket identifiers, independent of translated labels.
export function validGraph(graph) {
    if (!Array.isArray(graph?.nodes) || !Array.isArray(graph.links) || graph.nodes.length > 64 || graph.links.length > 256)
        return false;
    const ids = new Set();
    for (const n of graph.nodes) {
        if (!n || !Number.isInteger(n.id) || ids.has(n.id) || typeof n.kind !== "string" ||
            !Number.isFinite(n.x) || !Number.isFinite(n.y)) return false;
        ids.add(n.id);
    }
    return graph.nodes.filter(n => n.kind === "OutputMaterial").length === 1 &&
        graph.links.every(l => Array.isArray(l) && l.length === 4 && ids.has(l[0]) && ids.has(l[2]) &&
            typeof l[1] === "string" && typeof l[3] === "string");
}

export function linkSockets(graph, a, output, b, input) {
    const links = graph.links.filter(l => l[2] !== b || l[3] !== input);
    const downstream = new Set([b]);
    for (const id of downstream) for (const [from,,to] of links) if (from === id) downstream.add(to);
    if (downstream.has(a)) throw new Error("This link would create a cycle.");
    if (links.length >= 256) throw new Error("Limit of 256 links.");
    graph.links = [...links, [a, output, b, input]];
}

export function linearColor(hex) {
    return [...[1,3,5].map(i => {
        const c = parseInt(hex.slice(i,i+2),16)/255;
        return c <= .04045 ? c/12.92 : ((c+.055)/1.055)**2.4;
    }), 1];
}

export function displayColor(rgb) {
    return "#" + rgb.slice(0,3).map(c => {
        const v = c <= .0031308 ? 12.92*c : 1.055*c**(1/2.4)-.055;
        return Math.round(255*Math.min(1,Math.max(0,v))).toString(16).padStart(2,"0");
    }).join("");
}

export function initialGraph(item) {
    const s = item.shade || {};
    const values = { "Base Color": linearColor(s.color || item.color || "#b4b4b4"),
        Metallic: s.metalness ?? 0, Roughness: s.roughness ?? .5,
        "Transmission Weight": s.transmission || 0, "Coat Weight": s.clearcoat || 0, "Sheen Weight": s.sheen || 0 };
    return { nodes: [{ id: 1, kind: "BsdfPrincipled", x: 290, y: 80, values },
        { id: 2, kind: "OutputMaterial", x: 570, y: 80 }], links: [[1,"BSDF",2,"Surface"]] };
}
