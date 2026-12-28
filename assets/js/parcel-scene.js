const ParcelScene = (() => {
  const panel = document.getElementById("parcelScene");
  const canvas = document.getElementById("sceneCanvas");
  const ctx = canvas.getContext("2d");
  const caption = document.getElementById("sceneCaption");
  const palette = { height: "#f4c65b", setback: "#70bba5", road: "#617481", slo: "#396d99" };
  function sloGuideHeight(height, limit, span) {
    return Math.min(limit, (height ?? 0) + Math.max(2.8, Math.min(8, span * 0.19)));
  }
  let data, angle = -0.52, pointer = null;
  const meters = n => new Intl.NumberFormat("es-PE", {maximumFractionDigits: 2}).format(n) + " m";
  function draw() {
    if (panel.hidden || !data || !ctx) return;
    const {feature, road, width, setback, height, limit} = data;
    const polys = feature.geometry.type === "Polygon" ? [feature.geometry.coordinates] : feature.geometry.coordinates;
    const origin = polys[0][0][0];
    const local = p => [(p[0]-origin[0])*111320*Math.cos(origin[1]*Math.PI/180), (p[1]-origin[1])*110540];
    const polygons = polys.map(poly => poly.map(r => r.slice(0,-1).map(local)));
    const dot = (a,b) => a[0]*b[0]+a[1]*b[1];
    let best = Infinity, front;
    const lines = road?.geometry.type === "LineString" ? [road.geometry.coordinates] : road?.geometry.coordinates || [];
    const segments = [];
    for (const line of lines) {
      const coords=line.map(local);
      coords.slice(1).forEach((b,i)=>{
        const a=coords[i], dx=b[0]-a[0], dy=b[1]-a[1], length=Math.hypot(dx,dy);
        if(length) segments.push({a,unit:[dx/length,dy/length],length});
      });
    }
    for (const [part,poly] of polygons.entries()) {
      const ring=poly[0];
      const winding=Math.sign(ring.reduce((sum,a,i)=>{
        const b=ring[(i+1)%ring.length];
        return sum+a[0]*b[1]-a[1]*b[0];
      },0)) || 1;
      ring.forEach((a,i)=>{
        const b=ring[(i+1)%ring.length], dx=b[0]-a[0], dy=b[1]-a[1], length=Math.hypot(dx,dy);
        if(length<0.01) return;
        const axis=[dx/length,dy/length], normal=[-axis[1]*winding,axis[0]*winding];
        let score=segments.length ? Infinity : -length;
        for(const segment of segments){
          const v=[(a[0]+b[0])/2-segment.a[0],(a[1]+b[1])/2-segment.a[1]];
          const t=Math.max(0,Math.min(segment.length,dot(v,segment.unit)));
          const offset=[v[0]-t*segment.unit[0],v[1]-t*segment.unit[1]];
          score=Math.min(score,Math.hypot(...offset)+width*(1-Math.abs(dot(axis,segment.unit)))
            +2*Math.max(0,-dot(offset,normal))+1/(1+length));
        }
        if(score<best){
          best=score;
          front={a,axis:axis.map(value=>value*winding),normal,part};
        }
      });
    }
    if(!front) return;
    const {axis,normal}=front;
    const oriented = polygons.map(poly=>poly.map(r=>r.map(([x,y])=>[x*axis[0]+y*axis[1],x*normal[0]+y*normal[1]])));
    const ground=oriented.flatMap(poly=>poly[0]);
    const low=dot(front.a,normal);
    const frontage=oriented[front.part][0].filter(p=>Math.abs(p[1]-low)<0.15);
    const left=Math.min(...frontage.map(p=>p[0]))-2, right=Math.max(...frontage.map(p=>p[0]))+2;
    const street=[[left,low-width],[right,low-width],[right,low],[left,low]];
    function clip(r) {
      const out=[], cut=low+setback;
      for(let i=0;i<r.length;i++){
        const a=r[(i+r.length-1)%r.length], b=r[i];
        if ((a[1]>=cut)!==(b[1]>=cut)) out.push([a[0]+(cut-a[1])*(b[0]-a[0])/(b[1]-a[1]),cut]);
        if(b[1]>=cut) out.push(b);
      }
      return out;
    }
    const footprints=oriented.map((poly,index)=>index===front.part ? poly.map(clip) : poly).filter(poly=>poly[0].length>=3);
    const w=canvas.clientWidth,h=canvas.clientHeight,ratio=devicePixelRatio||1;
    if(!w||!h)return;
    canvas.width=Math.round(w*ratio);canvas.height=Math.round(h*ratio);ctx.scale(ratio,ratio);
    const cos=Math.cos(angle),sin=Math.sin(angle);
    const project=([x,y],z=0)=>[cos*x-sin*y,-0.46*(sin*x+cos*y)-0.89*z];
    const guide = limit == null ? 0 : sloGuideHeight(height, limit, right-left);
    const top=Math.max(height||0,guide), bounds=[...ground,...street].flatMap(p=>[project(p),project(p,top)]);
    const xs=bounds.map(p=>p[0]),ys=bounds.map(p=>p[1]),xmin=Math.min(...xs),xmax=Math.max(...xs),ymin=Math.min(...ys),ymax=Math.max(...ys);
    const scale=Math.max(.01,Math.min((w-50)/(xmax-xmin||1),(h-54)/(ymax-ymin||1)));
    function screen(p,z){const [x,y]=project(p,z);return [w/2+(x-(xmin+xmax)/2)*scale,h/2+(y-(ymin+ymax)/2)*scale];}
    function shape(rings,z,fill,stroke){
      ctx.beginPath();
      for(const r of rings){r.forEach((p,i)=>ctx[i?'lineTo':'moveTo'](...screen(p,z)));ctx.closePath();}
      if(fill){ctx.fillStyle=fill;ctx.fill("evenodd");}ctx.strokeStyle=stroke;ctx.stroke();
    }
    shape([street],0,palette.road,"#758c99");
    // Draw the markings and lettering in street coordinates before the building,
    // so the volume can occlude the pavement when viewed from behind.
    ctx.save();
    const streetCenter = screen([(left + right) / 2, low - width / 2], 0);
    ctx.transform(cos * scale, -0.46 * sin * scale, sin * scale, 0.46 * cos * scale, ...streetCenter);
    const streetLength = right - left;
    ctx.fillStyle = "#c9d3d5";
    const curb = Math.min(0.38, width * 0.05);
    ctx.fillRect(-streetLength / 2, -width / 2, streetLength, curb);
    ctx.fillRect(-streetLength / 2, width / 2 - curb, streetLength, curb);
    ctx.strokeStyle = "#f6edcc";
    ctx.lineWidth = 0.15;
    ctx.setLineDash([2.1, 1.6]);
    ctx.beginPath();
    ctx.moveTo(-streetLength / 2, 0);
    ctx.lineTo(streetLength / 2, 0);
    ctx.stroke();
    ctx.translate(0, width / 4);
    if (cos < 0) ctx.rotate(Math.PI);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.font = "600 16px system-ui";
    const streetName = road?.properties.via || "Frente referencial";
    const textScale = Math.min(width * 0.26 / 16, streetLength * 0.88 / Math.max(1, ctx.measureText(streetName).width), 27 / (16 * scale));
    ctx.scale(textScale, textScale);
    ctx.fillStyle = "#fafbf8";
    ctx.fillText(streetName, 0, 0);
    ctx.restore();
    for(const poly of oriented)shape(poly,0,palette.setback,"#438770");
    if(height!=null){
      const faces=[];
      for(const poly of footprints)for(const r of poly)r.forEach((a,i)=>{
        const b=r[(i+1)%r.length];faces.push({a,b,depth:project(a)[1]+project(b)[1]});
      });
      for(const {a,b} of faces.sort((a,b)=>a.depth-b.depth)){
        ctx.beginPath();[screen(a,0),screen(b,0),screen(b,height),screen(a,height)].forEach((p,i)=>ctx[i?'lineTo':'moveTo'](...p));ctx.closePath();
        const length=Math.hypot(b[0]-a[0],b[1]-a[1]) || 1;
        const light=Math.abs((b[0]-a[0])/length);
        ctx.fillStyle="hsl(42 74% "+(55+light*13)+"%)";ctx.fill();ctx.strokeStyle="#ad873c";ctx.stroke();
      }
      for(const poly of footprints)shape(poly,height,palette.height,"#a8843c");
    }
    function label(p,z,text,color){
      const pos=screen(p,z);ctx.font="600 13px system-ui";ctx.textAlign="center";
      const x=Math.max(8+ctx.measureText(text).width/2,Math.min(w-8-ctx.measureText(text).width/2,pos[0]));
      ctx.strokeStyle="white";ctx.lineWidth=4;ctx.strokeText(text,x,pos[1]);ctx.lineWidth=1;ctx.fillStyle=color;ctx.fillText(text,x,pos[1]);
    }
    if(limit!=null){
      ctx.setLineDash([6,4]);for(const poly of oriented)shape([poly[0]],guide,null,palette.slo);
      const p=ground.reduce((a,b)=>screen(a,0)[0]>screen(b,0)[0]?a:b);
      ctx.beginPath();ctx.moveTo(...screen(p,Math.min(guide,height||0)));ctx.lineTo(...screen(p,guide));ctx.stroke();ctx.setLineDash([]);
      label(p,guide,"SLO · "+meters(limit),palette.slo);
    }
  }
  canvas.onpointerdown=e=>{pointer=e.clientX;canvas.setPointerCapture(e.pointerId);};
  canvas.onpointermove=e=>{if(pointer!==null){angle+=(e.clientX-pointer)*.01;pointer=e.clientX;draw();}};
  canvas.onpointerup=canvas.onpointercancel=()=>{pointer=null;};
  new ResizeObserver(draw).observe(canvas);
  function close(){panel.hidden=true;}
  document.getElementById("sceneClose").onclick=close;
  return {open(){angle=-0.52;panel.hidden=false;},close,update(feature,road,width,setback,height,limit){
    data={feature,road,width,setback,height,limit};
    document.getElementById("sceneTitle").textContent="Modelo 3D · Lote "+feature.properties.cod_lote;
    caption.replaceChildren();
    for (const [key, text] of [
      ["height", height==null?"Altura sin fórmula":"Altura base · "+meters(height)],
      ["setback","Retiro · "+meters(setback)], ["road","Vía · "+meters(width)],
      ["slo",limit==null?"Sin dato SLO":"SLO · "+meters(limit)+" (guía simbólica)"]
    ]) {
      const item=document.createElement("span");
      item.className="scene-key scene-key-"+key;
      item.style.setProperty("--key-color",palette[key]);
      item.textContent=text;
      caption.append(item);
    }
    draw();
  }};
})();
