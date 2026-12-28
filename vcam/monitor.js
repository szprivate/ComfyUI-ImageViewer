// The grip line sets roll and width. Face the viewer so wrist rotations
// cannot turn the picture backwards or mirror the camera image.
export function placeMonitor(T, monitor, head, left, right, aspect) {
    const eye=new T.Vector3().copy(head.position);
    const across=new T.Vector3();
    let width=.32;
    if (left && right) {
        monitor.position.copy(left.position).lerp(right.position,.5);
        across.subVectors(right.position,left.position);
        width=T.MathUtils.clamp(across.length(),.18,.85);
    } else {
        const grip=left || right;
        if (!grip) return false;
        monitor.position.copy(grip.position).add(new T.Vector3(0,.15,0));
    }
    const normal=eye.sub(monitor.position);
    if (normal.length()<.15) return false;
    normal.normalize();
    const horizontal=new T.Vector3(1,0,0).applyQuaternion(head.orientation);
    if (across.projectOnPlane(normal).length()<.08) across.copy(horizontal).projectOnPlane(normal);
    if (across.lengthSq()<1e-6) return false;
    if (across.dot(horizontal)<0) across.negate();
    across.normalize();
    const up=new T.Vector3().crossVectors(normal,across);
    monitor.quaternion.setFromRotationMatrix(new T.Matrix4().makeBasis(across,up,normal));
    width=Math.min(width,.55*aspect);
    monitor.scale.set(width,width/aspect,1);
    return true;
}

const lensFields=[
    {key:"mm",label:"FOCAL LENGTH",min:5,max:500,step:1},
    {key:"focus",label:"FOCUS",min:.01,max:10000,step:.1},
    {key:"aperture",label:"F-STOP",min:0,max:64,step:.1}
];

export function lensStick() {
    let selected=0, axis=null, next=0, start=0;
    return {
        get selected(){return selected;},
        update(axes,time,settings) {
            const x=axes?.[2] || 0, y=axes?.[3] || 0;
            // Lock each gesture to one axis until the stick returns to center.
            if (Math.max(Math.abs(x),Math.abs(y))<.3) {axis=null;return;}
            if (!axis) {
                if (Math.max(Math.abs(x),Math.abs(y))<.6) return;
                if (Math.abs(x)>Math.abs(y)) {
                    axis="select";
                    selected=(selected+Math.sign(x)+lensFields.length)%lensFields.length;
                    return;
                }
                axis="adjust";
                start=next=time;
            }
            if (axis!=="adjust" || Math.abs(y)<.5 || time<next) return;
            next=time+(time===start ? 350 : 80);
            const {key,min,max,step}=lensFields[selected];
            const current=settings[key];
            if (!Number.isFinite(current)) return;
            const delta=time-start<1200 ? step : Math.max(step*5,Math.round(current*.05));
            const value=Math.min(max,Math.max(min,+(current-Math.sign(y)*delta).toFixed(2)));
            if (value!==current) return {[key]:value};
        }
    };
}

export function createLensHud(T,monitor,send) {
    const canvas=document.createElement("canvas");
    canvas.width=960;canvas.height=180;
    const ctx=canvas.getContext("2d"), texture=new T.CanvasTexture(canvas);
    texture.colorSpace=T.SRGBColorSpace;
    const strip=new T.Mesh(new T.PlaneGeometry(1,1),new T.MeshBasicMaterial({
        map:texture,transparent:true,toneMapped:false,depthWrite:false
    }));
    monitor.add(strip);
    const stick=lensStick();
    let last;
    function update(axes,time,settings) {
        const change=stick.update(monitor.visible ? axes : null,time,settings);
        if (!monitor.visible) return;
        if (change) {
            send(change);
            Object.assign(settings,change);
        }
        // Cancel the parent's nonuniform scale to keep text readable in portrait.
        const width=Math.min(.44,Math.max(.29,monitor.scale.x));
        strip.scale.set(width/monitor.scale.x,width*canvas.height/canvas.width/monitor.scale.y,1);
        strip.position.y=-.5-strip.scale.y*.56;
        const {mm,focus,aperture}=settings;
        const signature=[stick.selected,mm,focus,aperture].join("/");
        if (last===signature) return;
        last=signature;
        ctx.clearRect(0,0,960,180);
        ctx.textAlign="center";
        const values=[mm+" mm",String(focus),aperture ? "ƒ/"+aperture : "Off"];
        lensFields.forEach(({label},i)=>{
            const active=i===stick.selected, center=160+320*i;
            ctx.fillStyle=active ? "#73f8cc" : "#101a25";
            ctx.beginPath();ctx.roundRect(center-157,0,314,126,18);ctx.fill();
            ctx.fillStyle=active ? "#082720" : "#ecf4ff";
            ctx.font="bold 25px system-ui";ctx.fillText(label,center,36);
            ctx.font="bold 54px system-ui";ctx.fillText(values[i],center,99,290);
        });
        ctx.fillStyle="#101a25";
        ctx.beginPath();ctx.roundRect(138,131,684,49,16);ctx.fill();
        ctx.fillStyle="#dbe8f3";ctx.font="600 27px system-ui";
        ctx.fillText("Right stick     ← →  Select      ↑ ↓  Adjust",480,165);
        texture.needsUpdate=true;
    };
    return {update,dispose:()=>texture.dispose()};
}
