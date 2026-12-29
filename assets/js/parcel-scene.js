const ParcelScene = (() => {
  const palette = { height: "#f4c65b", setback: "#70bba5", road: "#617481", slo: "#396d99" };
  const setbackColor = value => value === 3 ? "#2563c4" : value === 5 ? "#ce343f" : palette.setback;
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
          if (dot(offset,normal)<0.5 || Math.abs(dot(axis,segment.unit))<0.85) continue;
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
      ...f, setback: i===0 ? (setback ?? f.match?.width ?? 0) : f.match.width
    }));
    if (!matches.length && (!segments.length || !Number.isFinite(front.score))) fronts[0].setback=0;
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
    const geo=p=>[origin[0]+p[0]/(111320*Math.cos(origin[1]*Math.PI/180)),origin[1]+p[1]/110540];
    const sourceBands=Retiros.forFeature(feature).bands;
    const bands=sourceBands.map(b=>({...b,color:b.width ? setbackColor(b.width) : "#87939b"}));
    const geometry=Retiros.buildableForFeature(feature);
    const unorient=([x,y])=>geo([axis[0]*x+normal[0]*y,axis[1]*x+normal[1]*y]);
    const roadFeatures=roads.map(r=>({type:"Feature",properties:{name:r.name,width:r.width},
      geometry:{type:"Polygon",coordinates:[[...r.ring,r.ring[0]].map(unorient)]}}));

    return {geometry,fronts,bands,roads:roadFeatures};
  }
  return {prepare,setbackColor};
})();
