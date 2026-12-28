const ParcelScene = (() => {
  const panel = document.getElementById("parcelScene");
  const canvas = document.getElementById("sceneCanvas");
  const ctx = canvas.getContext("2d");
  const caption = document.getElementById("sceneCaption");
  const palette = { height: "#f4c65b", setback: "#70bba5", road: "#617481", slo: "#396d99" };
  const setbackColor = value => value === 3 ? "#2563c4" : value === 5 ? "#ce343f" : palette.setback;
  let data, angle = -0.52, zoom = 1;
  const pointers = new Map();
  const meters = n => new Intl.NumberFormat("es-PE", {maximumFractionDigits: 2}).format(n) + " m";
  function prepare(feature, road, width, setback, matches, nearbyRoads = []) {
    const polys = feature.geometry.type === "Polygon" ? [feature.geometry.coordinates] : feature.geometry.coordinates;
    const origin = polys[0][0][0];
    const local = p => [(p[0]-origin[0])*111320*Math.cos(origin[1]*Math.PI/180), (p[1]-origin[1])*110540];
    const polygons = polys.map(poly => poly.map(r => r.slice(0,-1).map(local)));
    const dot = (a,b) => a[0]*b[0]+a[1]*b[1];
    const candidates = [];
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
        const match = matches.find(m => m.part === part && m.edge === i);
        if(matches.length && !match) return;
        let score=segments.length ? Infinity : -length;
        for(const segment of segments){
          const v=[(a[0]+b[0])/2-segment.a[0],(a[1]+b[1])/2-segment.a[1]];
          const t=Math.max(0,Math.min(segment.length,dot(v,segment.unit)));
          const offset=[v[0]-t*segment.unit[0],v[1]-t*segment.unit[1]];
          score=Math.min(score,Math.hypot(...offset)+width*(1-Math.abs(dot(axis,segment.unit)))
            +2*Math.max(0,-dot(offset,normal))+1/(1+length));
        }
        candidates.push({a,b,axis:axis.map(value=>value*winding),normal,part,match,score});
      });
    }
    candidates.sort((a,b)=>a.score-b.score);
    const front=candidates[0];
    if (!front) return null;
    const {axis,normal}=front;
    const orient=p=>[dot(p,axis),dot(p,normal)];
    const oriented=polygons.map(poly=>poly.map(r=>r.map(orient)));
    const ground=oriented.flatMap(poly=>poly[0]);
    const fronts=(matches.length ? candidates : [front]).map((f,i)=>({
      ...f, setback: i===0 ? setback ?? f.match?.width ?? 0 : f.match.width
    }));
    function secondaryRoad(f) {
      let best = null, bestScore = Infinity;
      for (const {road: candidate} of nearbyRoads) {
        if (candidate === road) continue;
        const g = candidate.geometry;
        const lines = g.type === "LineString" ? [g.coordinates] : g.coordinates;
        for (const line of lines) for (let i=1;i<line.length;i++) {
          const a=local(line[i-1]), b=local(line[i]);
          const dx=b[0]-a[0], dy=b[1]-a[1], length=Math.hypot(dx,dy);
          if (!length) continue;
          const unit=[dx/length,dy/length], alignment=Math.abs(dot(unit,f.axis));
          if (alignment<0.85) continue;
          const v=f.a.map((x,k)=>(x+f.b[k])/2-a[k]);
          const t=Math.max(0,Math.min(length,dot(v,unit)));
          const offset=v.map((x,k)=>x-t*unit[k]);
          const distance=Math.hypot(...offset);
          if (distance>Number(candidate.properties.ancho_m)/2+10 || dot(offset,f.normal)<-2) continue;
          const score=distance+20*(1-alignment);
          if(score<bestScore){best=candidate;bestScore=score;}
        }
      }
      return best;
    }
    const roads=fronts.map((f,i)=>{
      const section=i===0 ? road : secondaryRoad(f);
      const roadWidth=i===0 ? width : Number(section?.properties.ancho_m) || width;
      const level=dot(f.a,f.normal);
      const ends=polygons[f.part][0].filter(p=>Math.abs(dot(p,f.normal)-level)<0.2).map(p=>dot(p,f.axis));
      const left=Math.min(...ends)-2,right=Math.max(...ends)+2;
      const point=(x,y)=>orient(f.axis.map((u,k)=>u*x+f.normal[k]*(level+y)));
      return {width:roadWidth,reference:i>0 && !section,name:section?.properties.via || (i ? "Vía lateral referencial" : "Frente referencial"),
        left,right,point,ring:[point(left,0),point(right,0),point(right,-roadWidth),point(left,-roadWidth)]};
    });
    if (roads.length===2) {
      // Both carriageways terminate on the same diagonal across the junction.
      const intersection=(offset1,offset2)=>{
        const [u,v]=fronts.map(f=>f.normal);
        const a=dot(fronts[0].a,u)+offset1, b=dot(fronts[1].a,v)+offset2;
        const det=u[0]*v[1]-u[1]*v[0];
        return [(a*v[1]-b*u[1])/det,(b*u[0]-a*v[0])/det];
      };
      const inner=intersection(0,0),outer=intersection(-roads[0].width,-roads[1].width);
      roads.forEach((r,i)=>{
        const x=dot(inner,fronts[i].axis);
        if(Math.abs(x-r.left)<Math.abs(x-r.right)){
          r.left=x; r.ring[0]=orient(inner); r.ring[3]=orient(outer);
        }else{
          r.right=x; r.ring[1]=orient(inner); r.ring[2]=orient(outer);
        }
      });
    }
    function clip(r, f) {
      const out=[], distance=p=>dot(p,f.normal)-dot(f.a,f.normal)-f.setback;
      for(let i=0;i<r.length;i++){
        const a=r[(i+r.length-1)%r.length], b=r[i], da=distance(a), db=distance(b);
        if ((da>=0)!==(db>=0)) out.push(a.map((v,k)=>v+da/(da-db)*(b[k]-v)));
        if(db>=0) out.push(b);
      }
      return out;
    }
    const clipped=polygons.map((poly,part)=>poly.map(r=>
      fronts.filter(f=>f.part===part && f.setback>0).reduce(clip,r)
    )).filter(poly=>poly[0].length>=3).map(poly=>poly.filter(r=>r.length>=3));
    const footprints=clipped.map(poly=>poly.map(r=>r.map(orient)));
    const geo=p=>[origin[0]+p[0]/(111320*Math.cos(origin[1]*Math.PI/180)),origin[1]+p[1]/110540];
    const coordinates=clipped.map(poly=>poly.map(r=>[...r,r[0]].map(geo)));
    const bands=fronts.map(f=>{
      const outside={...f,normal:f.normal.map(v=>-v),setback:-f.setback};
      const rings=polygons[f.part].map(r=>clip(r,outside));
      const valid=rings[0].length>=3 && f.setback>0 ? rings.filter(r=>r.length>=3) : [];
      return {rings:valid.map(r=>r.map(orient)),color:setbackColor(f.setback),
        geometry:{type:"Polygon",coordinates:valid.map(r=>[...r,r[0]].map(geo))}};
    });
    const geometry={type:"MultiPolygon",coordinates};
    return {geometry,fronts,orient,oriented,ground,roads,bands,footprints};
  }
  function draw() {
    if (panel.hidden || !data?.scene || !ctx) return;
    const {scene, road,width,height,limit}=data;
    const {fronts,orient,oriented,ground,roads,bands,footprints}=scene;
    const showSlo=limit!=null && document.getElementById("sloCard").open;
    const w=canvas.clientWidth,h=canvas.clientHeight,ratio=devicePixelRatio||1;
    if(!w||!h)return;
    canvas.width=Math.round(w*ratio);canvas.height=Math.round(h*ratio);ctx.scale(ratio,ratio);
    const cos=Math.cos(angle),sin=Math.sin(angle);
    const project=([x,y],z=0)=>[cos*x-sin*y,-0.46*(sin*x+cos*y)-0.89*z];
    const guide = showSlo ? limit : 0;
    const top=Math.max(height||0,guide), bounds=[...ground,...roads.flatMap(r=>r.ring)].flatMap(p=>[project(p),project(p,top)]);
    const xs=bounds.map(p=>p[0]),ys=bounds.map(p=>p[1]),xmin=Math.min(...xs),xmax=Math.max(...xs),ymin=Math.min(...ys),ymax=Math.max(...ys);
    const scale=zoom*Math.max(.01,Math.min((w-50)/(xmax-xmin||1),(h-54)/(ymax-ymin||1)));
    function screen(p,z){const [x,y]=project(p,z);return [w/2+(x-(xmin+xmax)/2)*scale,h/2+(y-(ymin+ymax)/2)*scale];}
    function shape(rings,z,fill,stroke){
      ctx.beginPath();
      for(const r of rings){r.forEach((p,i)=>ctx[i?'lineTo':'moveTo'](...screen(p,z)));ctx.closePath();}
      if(fill){ctx.fillStyle=fill;ctx.fill("evenodd");}ctx.strokeStyle=stroke;ctx.stroke();
    }
    for(const r of roads) shape([r.ring],0,palette.road,palette.road);
    for(const r of roads) {
      const {left,right,width,point,name}=r;
      const length=right-left;
      if (length<=0) continue;
      const mid=(right+left)/2;
      const center=screen(point(mid,-width/2),0);
      const x=screen(point(mid+1,-width/2),0), y=screen(point(mid,-width/2-1),0);
      ctx.save();
      ctx.transform(x[0]-center[0],x[1]-center[1],y[0]-center[0],y[1]-center[1],...center);
      ctx.fillStyle="#c9d3d5";
      ctx.fillRect(-length/2,-width/2,length,Math.min(.38,width*.05));
      ctx.strokeStyle="#f6edcc";ctx.lineWidth=.16;ctx.setLineDash([2.1,1.6]);
      ctx.beginPath();ctx.moveTo(-length/2+1,0);ctx.lineTo(length/2-1,0);ctx.stroke();
      ctx.translate(0,width/4);
      if(x[0]<center[0]) ctx.rotate(Math.PI);
      ctx.font="600 16px system-ui";ctx.textAlign="center";ctx.textBaseline="middle";
      const textScale=Math.min(width*.26/16,length*.86/Math.max(1,ctx.measureText(name).width),27/(16*scale));
      ctx.scale(textScale,textScale);ctx.fillStyle="#fff";ctx.fillText(name,0,0);
      ctx.restore();
    }
    for(const poly of oriented)shape(poly,0,"#dde6df","#72857a");
    for(const band of bands) if(band.rings.length) shape(band.rings,0,band.color,band.color);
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
    if (height!=null && footprints.length) {
      const roof=footprints[0][0];
      const center=roof.reduce((p,q)=>[p[0]+q[0]/roof.length,p[1]+q[1]/roof.length],[0,0]);
      label(center,height,"Cálculo · "+meters(height),"#754b09");
    }
    if(fronts.length>1) fronts.forEach((f,i)=>{
      const middle=f.a.map((v,k)=>(v+f.b[k])/2+f.normal[k]*f.setback/2);
      label(orient(middle),0,"F"+(i+1)+" · "+meters(f.setback),setbackColor(f.setback));
    });
    if(showSlo){
      ctx.setLineDash([6,4]);for(const poly of oriented)shape([poly[0]],guide,null,palette.slo);
      const p=ground.reduce((a,b)=>screen(a,0)[0]>screen(b,0)[0]?a:b);
      ctx.beginPath();ctx.moveTo(...screen(p,Math.min(guide,height||0)));ctx.lineTo(...screen(p,guide));ctx.stroke();ctx.setLineDash([]);
      label(p,guide,"SLO · "+meters(limit),palette.slo);
    }
  }
  canvas.onpointerdown=e=>{
    pointers.set(e.pointerId,[e.clientX,e.clientY]);
    canvas.setPointerCapture(e.pointerId);
  };
  canvas.onpointermove=e=>{
    const previous=pointers.get(e.pointerId);
    if (!previous) return;
    const next=[e.clientX,e.clientY];
    pointers.set(e.pointerId,next);
    if (pointers.size===1) {
      angle+=(next[0]-previous[0])*.01;
      draw();
    } else if (pointers.size===2) {
      const other=[...pointers.entries()].find(([id])=>id!==e.pointerId)[1];
      const distance=p=>Math.hypot(p[0]-other[0],p[1]-other[1]);
      if(distance(previous)>1) changeZoom(distance(next)/distance(previous));
    }
  };
  canvas.onlostpointercapture=canvas.onpointerup=canvas.onpointercancel=e=>pointers.delete(e.pointerId);
  function changeZoom(factor){zoom=Math.min(6,Math.max(.4,zoom*factor));draw();}
  canvas.addEventListener("wheel",e=>{e.preventDefault();changeZoom(e.deltaY<0 ? 1.12 : 1/1.12);},{passive:false});
  document.getElementById("sceneZoomIn").onclick=()=>changeZoom(1.25);
  document.getElementById("sceneZoomOut").onclick=()=>changeZoom(.8);
  document.getElementById("sloCard").addEventListener("toggle",()=>{zoom=1;draw();});
  new ResizeObserver(draw).observe(canvas);
  function close(){panel.hidden=true;}
  document.getElementById("sceneClose").onclick=close;
  return {prepare,setbackColor,open(){angle=-0.52;zoom=1;panel.hidden=false;},close,update(feature,road,width,scene,height,limit){
    if(scene?.fronts.length===2 && (data?.feature!==feature || data?.road!==road || !data)) {
      const side=scene.orient(scene.fronts[1].normal);
      angle=Math.atan2(side[0],1+side[1]);
    }
    data={feature,road,width,scene,height,limit};
    document.getElementById("sceneTitle").textContent="Modelo 3D · Lote "+feature.properties.cod_lote;
    caption.replaceChildren();
    for (const [key, text, color] of [
      ["height", height==null?"Altura sin fórmula":"Altura calculada · "+meters(height)],
      ...(scene?.fronts || []).map((f,i)=>["setback",(scene.fronts.length>1 ? "Retiro F"+(i+1) : "Retiro")+" · "+meters(f.setback),setbackColor(f.setback)]),
      ...(scene?.roads || []).map((r,i)=>["road",(scene.roads.length>1 ? "Vía F"+(i+1) : "Vía")+" · "+meters(r.width)+(r.reference ? " (referencial)" : "")]),
      ["slo",limit==null?"Sin dato SLO":"SLO · "+meters(limit)]
    ]) {
      const item=document.createElement("span");
      item.className="scene-key scene-key-"+key;
      item.style.setProperty("--key-color",color || palette[key]);
      item.textContent=text;
      caption.append(item);
    }
    draw();
  }};
})();
