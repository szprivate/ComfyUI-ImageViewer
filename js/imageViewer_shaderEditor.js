import { blenderJob } from "./imageViewer_blender.js";
import { initialGraph, linkSockets, linearColor, displayColor, validGraph } from "./imageViewer_shaderGraph.js";
import { notice } from "./imageViewer_notice.js";
import { shaderPalette } from "./imageViewer_theme.js";

const css = `
:host{${shaderPalette()}color-scheme:var(--iv-shader-scheme);accent-color:var(--iv-shader-accent);flex:1;min-height:0;min-width:0;container-type:inline-size;color:var(--iv-shader-text);background:var(--iv-shader-panel);font:12px system-ui}
section{height:100%;display:flex;flex-direction:column;overflow:auto}
header select{max-width:175px}
.library{display:flex;gap:6px;align-items:center;flex-wrap:wrap;padding:6px 10px;background:var(--iv-shader-panel)}
.library[hidden]{display:none}
.library select{max-width:220px}
header,footer,.row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
header,footer{padding:4px 8px;background:var(--iv-shader-bar)}
strong{margin-right:auto}button,select,input{font:inherit;background:var(--iv-shader-button);color:inherit;border:1px solid var(--iv-shader-border);border-radius:5px;padding:5px 8px;min-width:0}
button,select{cursor:pointer}button:hover{background:var(--iv-shader-hover)}button:disabled{opacity:.45}
.primary{background:var(--iv-shader-selected);border-color:var(--iv-shader-accent);font-weight:600}
:focus-visible{outline:2px solid var(--iv-shader-accent);outline-offset:-2px}
option,optgroup{background:var(--iv-shader-button);color:var(--iv-shader-text)}
main{display:grid;grid-template-columns:minmax(0,1fr) min(36%,265px);min-height:120px;flex:1}
.canvas{overflow:clip;position:relative;touch-action:none;cursor:grab;outline:none;background:var(--iv-shader-canvas) radial-gradient(var(--iv-shader-grid) 1px,transparent 1px) 0 0/18px 18px}
.canvas.panning{cursor:grabbing}
.board{position:absolute;left:0;top:0;transform-origin:top left}
svg{position:absolute;inset:0;overflow:visible;pointer-events:none}
article{cursor:default;position:absolute;width:213px;border-radius:8px;background:var(--iv-shader-card);box-shadow:0 6px 16px #0005;border:1px solid var(--iv-shader-border)}
article.active{outline:2px solid var(--iv-shader-accent)}
h3{background:color-mix(in srgb,var(--category) 23%,var(--iv-shader-card));margin:0;padding:9px 10px;font-size:13px;cursor:move;touch-action:none;user-select:none;border-radius:7px 7px 0 0}
.port{border:none;background:none;width:100%;display:flex;align-items:center;gap:8px;padding:5px 8px;text-align:left}
.port.out{justify-content:flex-end}.chosen{background:var(--iv-shader-selected)}
i{border-radius:50%;width:10px;height:10px;display:inline-block;border:1px solid var(--iv-shader-canvas)}
aside{overflow:auto;padding:12px;background:var(--iv-shader-panel)}
img.preview{width:100%;max-height:180px;object-fit:contain;border-radius:6px;display:block;margin-bottom:8px}
.row{margin:8px 0}.row>label{flex:1}
input[type=number]{width:65px}input[type=color]{width:65px;height:28px;padding:1px}
aside select,aside input[type=file]{max-width:100%}small{color:var(--iv-shader-muted)}
@container (max-width:680px){
    main{grid-template-columns:1fr;grid-template-rows:minmax(130px,1fr) minmax(100px,36%);min-height:235px}
    header,footer{gap:4px}
    footer .status{flex-basis:100%}
    img.preview{float:right;width:38%;margin-left:8px}
}
.status{flex:1;font-size:12px}h4{margin:16px 0 8px;font-size:14px}
`;

export async function editShader(p, item) {
    const view = p._modelView();
    if (!view?.root) return;
    function showPanel() {
        p.setPanelDocked("shader3d", true);
        if (p._dockEntry("shader3d")?.entry.collapsed) p.dockToggleCollapsed("shader3d");
    }
    if (view.shaderDock?.item === item) return showPanel();
    if (view.shaderDock && !view.shaderDock.close()) return;
    const variants = new Map();
    const variantKey = n => JSON.stringify([n.kind, n.settings]);
    const schemaFor = n => variants.get(variantKey(n)) || catalog[n.kind];
    async function loadVariants(nodes) {
        const specs = nodes.filter(n => n.settings && !variants.has(variantKey(n)))
            .map(({id,kind,settings}) => ({id,kind,settings}));
        if (!specs.length) return;
        const schemas = await (await blenderJob({ op: "shader_catalog", variants: specs })).json();
        for (const spec of specs) variants.set(variantKey(spec), schemas[spec.id]);
    }
    let catalog;
    try { catalog = await (await blenderJob({ op: "shader_catalog" })).json(); }
    catch (e) { notice("error", "Shader editor unavailable", e.message); return; }
    const graph = structuredClone(item.blenderGraph || initialGraph(item));
    if (!validGraph(graph) || graph.nodes.some(n => !Object.hasOwn(catalog, n.kind))) {
        notice("error", "Shader unavailable", "This Blender version lacks a node in the saved material."); return;
    }
    try { await loadVariants(graph.nodes); }
    catch (e) { notice("error", "Shader settings unavailable", e.message); return; }
    const doc = p.container.ownerDocument, host = doc.createElement("div");
    if (view.shaderDock || !view.root?.isConnected) return;
    host.className = "shader-dock";
    p.shader3dPanel.append(host);
    showPanel();
    const shadow = host.attachShadow({mode:"open"});
    function add(parent, tag, text="", cls="") {
        const el = doc.createElement(tag);
        el.className = cls; el.textContent = text; parent.append(el); return el;
    }
    function button(parent, label, fn, cls) {
        const b = add(parent,"button",label,cls);
        b.onclick = async () => {
            try { await fn(); } catch (e) { status.textContent = e.message; }
        };
        return b;
    }
    add(shadow,"style",css);
    const box = add(shadow,"section");
    const head = add(box,"header");
    const library = add(box,"div","","library");
    library.hidden = true;
    add(head,"strong",item.name);
    const pick = add(head,"select");
    const groups = new Map();
    for (const [kind, schema] of Object.entries(catalog)) {
        if (kind === "OutputMaterial") continue;
        if (!groups.has(schema.group)) {
            const group = add(pick,"optgroup"); group.label = schema.group; groups.set(schema.group,group);
        }
        add(groups.get(schema.group),"option",schema.label).value = kind;
    }
    const main = add(box,"main"), canvas = add(main,"div","","canvas"), board = add(canvas,"div","","board");
    const aside = add(main,"aside"), preview = add(aside,"img","","preview");
    const inspector = add(aside,"div"), foot = add(box,"footer"), status = add(foot,"div","","status");
    let selected = graph.nodes[0], pending = null, zoom = 1, previewUrl = "", revision = 0;
    const expanded = new Set(), history = [], redo = [];
    function changed() {
        revision++;
        status.textContent = "Changes pending · Preview to check the material.";
    }
    function record() {
        history.push(structuredClone(graph)); if (history.length > 25) history.shift();
        redo.length = 0; changed();
    }
    function undo(from,to) {
        if (!from.length) return;
        to.push(structuredClone(graph)); Object.assign(graph,from.pop());
        selected = graph.nodes[0]; pending = null; changed(); draw();
    }
    function select(node) {
        selected = node;
        for (const el of board.querySelectorAll("article")) el.classList.toggle("active", +el.dataset.id === node.id);
        inspect();
    }
    // Use Comp's graph coordinates, wheel sensitivity and zoom limits.
    let panX = 0, panY = 0, fitted = true;
    function placeBoard() {
        board.style.transform = `translate(${panX}px,${panY}px) scale(${zoom})`;
        const step = 18 * zoom * (zoom < .35 ? 4 : 1);
        canvas.style.backgroundSize = `${step}px ${step}px`;
        canvas.style.backgroundPosition = `${panX-step/2}px ${panY-step/2}px`;
    }
    function zoomAt(scale, x=canvas.clientWidth/2, y=canvas.clientHeight/2) {
        const next = Math.max(.15, Math.min(3, scale));
        panX = x - (x-panX)*next/zoom;
        panY = y - (y-panY)*next/zoom;
        zoom = next;
        fitted = false;
        placeBoard();
    }
    canvas.tabIndex = 0;
    canvas.addEventListener("wheel", e => {
        e.preventDefault(); e.stopPropagation();
        const r = canvas.getBoundingClientRect();
        zoomAt(zoom * Math.exp(-e.deltaY*.0015), e.clientX-r.left, e.clientY-r.top);
    }, {passive:false});
    canvas.addEventListener("pointerdown", e => {
        if (e.button !== 0 && e.button !== 1) return;
        canvas.focus({preventScroll:true});
        if (e.button === 0 && e.target.closest("article")) return;
        e.preventDefault(); e.stopPropagation();
        const x = e.clientX-panX, y = e.clientY-panY;
        canvas.setPointerCapture(e.pointerId);
        canvas.classList.add("panning");
        canvas.onpointermove = move => {
            if (move.pointerId !== e.pointerId) return;
            panX = move.clientX-x; panY = move.clientY-y;
            fitted = false; placeBoard();
        };
        canvas.onlostpointercapture = () => {
            canvas.onpointermove = null;
            canvas.classList.remove("panning");
        };
    }, true);
    host.addEventListener("keydown", e => {
        e.stopPropagation();
        if (e.composedPath()[0].matches("input,select,textarea")) return;
        if (e.key.toLowerCase() === "f" && !e.ctrlKey && !e.metaKey && !e.altKey) {
            e.preventDefault(); fit();
        }
    });
    pick.value = "TexNoise";
    button(head,"+ Add", () => {
        if (graph.nodes.length >= 64) throw new Error("Limit of 64 nodes.");
        record();
        selected = { id: Math.max(...graph.nodes.map(n => n.id))+1, kind: pick.value,
            x: Math.round((20-panX)/zoom), y: Math.round((18-panY)/zoom)+(graph.nodes.length-2)%5*34 };
        fitted=false; graph.nodes.push(selected); draw();
    });
    button(head,"Undo",()=>undo(history,redo)); button(head,"Redo",()=>undo(redo,history));
    button(head,"−",()=>zoomAt(zoom/1.2)); button(head,"+",()=>zoomAt(zoom*1.2));
    button(head,"Fit",fit).title="Frame all nodes (F)";
    const request = async job => (await blenderJob(job)).json();
    const files = add(library,"select"), materials = add(library,"select");
    files.title = "Saved Blender scene"; materials.title = "Material";
    async function listMaterials() {
        materials.replaceChildren();
        if (!files.value) return;
        const file = files.value;
        const {names} = await request({op:"read_material", file});
        if (file !== files.value) return;
        materials.replaceChildren();
        for (const name of names) add(materials,"option",name);
        status.textContent = names.length ? "Choose a material to load into the graph." : "No materials in this file.";
    }
    files.onchange = () => listMaterials().catch(e => status.textContent=e.message);
    async function refresh() {
        const previous = files.value;
        const result = await request({op:"scene_files"});
        files.replaceChildren();
        for (const file of result.files) add(files,"option",file);
        if (result.files.includes(previous)) files.value = previous;
        status.textContent = "Send a scene to Blender or place a trusted .blend in ~/.imageviewer/scenes/";
        await listMaterials();
    }
    button(library,"Load material",async()=>{
        if (!materials.value) throw new Error("Choose a saved material first.");
        const rev = revision;
        const next = await request({op:"read_material", file:files.value, material:materials.value});
        if (!validGraph(next)) throw new Error("Unsupported Blender graph.");
        await loadVariants(next.nodes);
        if (rev !== revision || !host.isConnected) return;
        record(); Object.assign(graph,next); pending=null; expanded.clear();
        selected=graph.nodes.find(n=>n.kind==="BsdfPrincipled") || graph.nodes[0];
        library.hidden=true;
        draw(); fit();
        status.textContent="Material loaded. Preview or apply to " + item.name + ".";
    });
    button(library,"Refresh",refresh);
    add(library,"small","~/.imageviewer/scenes/");
    button(head,"From Blender",async()=>{
        library.hidden=!library.hidden;
        if (!library.hidden) await refresh();
    });
    button(head,"Cancel",()=>close());
    // Retain socket type cues while adapting their contrast to the palette.
    const colors = {SHADER:"#82d599",RGBA:"#e8c358",VECTOR:"#9093ff",VALUE:"#b8c2ca",BOOLEAN:"#df92d6"};
    const ports = new Map();
    const idOf = (id,side,key) => JSON.stringify([id,side,key]);
    function wires() {
        const svg = board.querySelector("svg"); svg.replaceChildren();
        const origin = board.getBoundingClientRect();
        for (const [a,out,b,input] of graph.links) {
            const start = ports.get(idOf(a,1,out)), end = ports.get(idOf(b,0,input));
            if (!start || !end) continue;
            const xy = dot => {
                const r = dot.getBoundingClientRect();
                return [(r.left-origin.left+r.width/2)/zoom,(r.top-origin.top+r.height/2)/zoom];
            };
            const [x,y] = xy(start), [u,v] = xy(end), d = Math.max(50,Math.abs(u-x)/2);
            const path = doc.createElementNS(svg.namespaceURI,"path");
            path.setAttribute("d",`M${x},${y} C${x+d},${y} ${u-d},${v} ${u},${v}`);
            path.setAttribute("stroke",start.style.backgroundColor);
            path.setAttribute("stroke-width","2.5"); path.setAttribute("fill","none"); svg.append(path);
        }
    }
    function draw() {
        board.replaceChildren(); ports.clear();
        const svg = doc.createElementNS("http://www.w3.org/2000/svg","svg");
        svg.setAttribute("width","1"); svg.setAttribute("height","1"); board.append(svg);
        for (const n of graph.nodes) {
            const schema = schemaFor(n), card = add(board,"article");
            card.dataset.id = n.id;
            const place = () => { card.style.left=n.x+"px"; card.style.top=n.y+"px"; };
            place();
            const bar = add(card,"h3",schema.label);
            const category = {Shader:colors.SHADER, Output:"#dc6458", Texture:"#db8536", Color:colors.RGBA, Vector:colors.VECTOR};
            bar.style.setProperty("--category", category[schema.group] || "var(--iv-shader-accent)");
            bar.onpointerdown = e => {
                if (e.button !== 0) return;
                select(n); bar.setPointerCapture(e.pointerId);
                const x=n.x, y=n.y; let moved=false;
                bar.onpointermove = ev => {
                    if (!moved) { record(); moved=true; fitted=false; }
                    n.x=Math.round(x+(ev.clientX-e.clientX)/zoom);
                    n.y=Math.round(y+(ev.clientY-e.clientY)/zoom);
                    place(); wires();
                };
                bar.onlostpointercapture=()=>bar.onpointermove=null;
            };
            function socket(s, side) {
                const key=idOf(n.id,side,s.id);
                const b=button(card,s.name,()=>{
                    select(n);
                    if (side) {
                        pending=pending?.key===key ? null : {key,id:n.id,s};
                        status.textContent=pending ? "Choose an input socket to connect." : "Link cancelled.";
                    } else if (pending) {
                        if ((pending.s.type==="SHADER") !== (s.type==="SHADER")) throw new Error("Choose compatible socket types.");
                        const proposed={links:graph.links};
                        linkSockets(proposed,pending.id,pending.s.id,n.id,s.id);
                        record(); graph.links=proposed.links; pending=null;
                    } else {
                        const link=graph.links.findIndex(l=>l[2]===n.id && l[3]===s.id);
                        if (link<0) return;
                        record(); graph.links.splice(link,1);
                    }
                    draw();
                },"port"+(side?" out":"")+(pending?.key===key?" chosen":""));
                const dot=add(b,"i"); if (!side) b.prepend(dot);
                dot.style.backgroundColor = `color-mix(in srgb, ${colors[s.type] || colors.VALUE} 65%, var(--iv-shader-text))`;
                ports.set(key,dot);
                b.title=s.id+" · "+s.type;
            }
            schema.outputs.forEach(s=>socket(s,1));
            schema.inputs.forEach((s,i)=>{
                if (i<6 || expanded.has(n.id) || graph.links.some(l=>l[2]===n.id && l[3]===s.id)) socket(s,0);
            });
            if (schema.inputs.length>6) button(card,expanded.has(n.id)?"Fewer inputs":"All inputs",()=>{
                if (expanded.has(n.id)) expanded.delete(n.id); else expanded.add(n.id); draw();
            },"port");
        }
        select(selected); wires();
    }
    function inspect() {
        inspector.replaceChildren();
        const n = selected, schema = schemaFor(n);
        add(inspector,"h4",schema.label);
        const row = label => { const r=add(inspector,"div","","row"); add(r,"label",label); return r; };
        function field(label, value, type, save) {
            const r=row(label);
            function input(kind,v,fn) {
                const el=add(r,"input"); el.type=kind;
                if (kind==="checkbox") el.checked=v; else el.value=v;
                if (kind==="number") el.step=type==="INT"?"1":"any";
                el.onchange=()=>{
                    if (!el.checkValidity()) return;
                    record(); fn(kind==="checkbox"?el.checked:kind==="number"?Number(el.value):el.value);
                };
            }
            if (type==="RGBA") {
                input("color",displayColor(value),hex=>{ value=linearColor(hex); save(value); });
            } else if (Array.isArray(value)) {
                value.forEach((v,i)=>input("number",v,x=>{ value=value.slice(); value[i]=x; save(value); }));
            } else input(type==="BOOLEAN"?"checkbox":"number",value,save);
        }
        for (const [key,setting] of Object.entries(schema.settings)) {
            const el=add(row(key.replaceAll("_"," ")),"select");
            for (const [id,label] of setting.choices) add(el,"option",label).value=id;
            el.value=n.settings?.[key]??setting.value;
            el.onchange=async()=>{
                const next = {...n, settings:{...n.settings,[key]:el.value}};
                const rev = revision;
                el.disabled = true;
                try {
                    await loadVariants([next]);
                    if (!host.isConnected || rev !== revision) return;
                    record(); n.settings=next.settings; pending=null;
                    const {inputs,outputs}=schemaFor(n);
                    graph.links=graph.links.filter(([a,out,b,input])=>
                        (a!==n.id || outputs.some(s=>s.id===out)) && (b!==n.id || inputs.some(s=>s.id===input)));
                } catch (e) { status.textContent=e.message; }
                finally { if (host.isConnected) draw(); }
            };
        }
        if (n.kind==="Value" || n.kind==="RGB") {
            const out=schema.outputs[0];
            field(out.name,n.constant??out.value,out.type,x=>n.constant=x);
        }
        if (n.kind==="TexImage") {
            const file=add(row(n.png?"Replace image":"Load image"),"input");
            file.type="file"; file.accept="image/png,image/jpeg,image/webp";
            file.onchange=async()=>{
                if (!file.files[0]) return;
                try {
                    const image=await createImageBitmap(file.files[0]);
                    const c=doc.createElement("canvas"), k=Math.min(1,4096/Math.max(image.width,image.height));
                    c.width=image.width*k; c.height=image.height*k;
                    c.getContext("2d").drawImage(image,0,0,c.width,c.height); image.close();
                    record(); n.png=c.toDataURL().split(",")[1]; inspect();
                } catch { status.textContent="The texture could not be decoded."; }
            };
            field("Non-color data",!!n.linear,"BOOLEAN",v=>n.linear=v);
        }
        if (n.kind==="ValToRGB") {
            n.ramp??=[[0,[0,0,0,1]],[1,[1,1,1,1]]];
            n.ramp.forEach((stop,i)=>{
                field("Position "+(i+1),stop[0],"VALUE",x=>stop[0]=Math.max(0,Math.min(1,x)));
                field("Color "+(i+1),stop[1],"RGBA",x=>stop[1]=x);
                if (n.ramp.length>2) button(inspector,"Remove stop "+(i+1),()=>{record(); n.ramp.splice(i,1);inspect();});
            });
            if (n.ramp.length<32) button(inspector,"Add stop",()=>{record();n.ramp.push([.5,[.5,.5,.5,1]]);inspect();});
        }
        for (const s of schema.inputs) {
            if (s.value===undefined || graph.links.some(l=>l[2]===n.id && l[3]===s.id)) continue;
            field(s.name,n.values?.[s.id]??s.value,s.type,x=>(n.values??={})[s.id]=x);
        }
        if (n.kind!=="OutputMaterial") button(inspector,"Delete node",()=>{
            record(); graph.nodes=graph.nodes.filter(v=>v!==n);
            graph.links=graph.links.filter(l=>l[0]!==n.id && l[2]!==n.id);
            pending=null; selected=graph.nodes[0]; draw();
        });
    }
    function check() {
        if (!graph.links.some(l=>l[2]===graph.nodes.find(n=>n.kind==="OutputMaterial").id))
            throw new Error("Connect a shader to Material Output first.");
        if (graph.nodes.some(n=>n.kind==="TexImage" && !n.png)) throw new Error("Load an image for each Image Texture node.");
    }
    const render=button(foot,"Preview in Cycles",async()=>{
        check();
        const rev=revision; render.disabled=true; status.textContent="Rendering preview…";
        try {
            const blob=await (await blenderJob({op:"shader_preview",graph})).blob();
            if (!host.isConnected) return;
            if (previewUrl) URL.revokeObjectURL(previewUrl);
            preview.src=previewUrl=URL.createObjectURL(blob);
            aside.scrollTop=0; status.textContent=revision===rev?"Cycles preview ready.":"Preview is out of date.";
        } finally { render.disabled=false; }
    });
    async function commit(value) {
        if (!p.previzScene()?.items.includes(item)) throw new Error("The item is no longer in this scene.");
        p.previzSnapshot("Blender shader");
        if (value) item.blenderGraph=value; else delete item.blenderGraph;
        close(true); await p.previzChanged({reload:true});
    }
    if (item.blenderGraph) button(foot,"Remove graph",()=>commit(null));
    button(foot,"Apply shader",async()=>{ check(); await commit(graph); },"primary");
    function close(force=false) {
        if (!force && revision && !view.win.confirm("Discard unapplied shader changes?")) return false;
        observer.disconnect();
        if (previewUrl) URL.revokeObjectURL(previewUrl);
        host.remove();
        view.shaderDock=null;
        p.setPanelDocked("shader3d",false);
        return true;
    }
    function fit() {
        const cards = [...board.querySelectorAll("article")];
        const w = canvas.clientWidth, h = canvas.clientHeight;
        if (!w || !h || !cards.length) return;
        const left = Math.min(...cards.map(c=>c.offsetLeft));
        const top = Math.min(...cards.map(c=>c.offsetTop));
        const right = Math.max(...cards.map(c=>c.offsetLeft+c.offsetWidth));
        const bottom = Math.max(...cards.map(c=>c.offsetTop+c.offsetHeight));
        zoom = Math.max(.15, Math.min(1.5, w/(right-left+60), h/(bottom-top+50)));
        panX = (w-(right+left)*zoom)/2;
        panY = (h-(bottom+top)*zoom)/2;
        fitted = true;
        placeBoard();
    }
    let width = canvas.clientWidth, height = canvas.clientHeight;
    const observer = new view.win.ResizeObserver(() => {
        if (!canvas.clientWidth || !canvas.clientHeight) return;
        if (fitted) fit();
        else {
            // Keep the graph point in the middle when changing dock slots.
            panX += (canvas.clientWidth-width)/2;
            panY += (canvas.clientHeight-height)/2;
            placeBoard();
        }
        width = canvas.clientWidth;
        height = canvas.clientHeight;
        wires();
    });
    observer.observe(canvas);
    view.shaderDock={item,close};
    status.textContent="Drag to pan · Wheel to zoom · F to frame all · Click an output then an input to connect";
    draw(); fit();
    canvas.focus({preventScroll:true});
}
