// Associate the source viewer's actual setback polygons with cadastral parcels.
const Retiros = (() => {
  const sx=111320*Math.cos(-12.1*Math.PI/180), sy=111320;
  const project=([x,y])=>[(x+77)*sx,(y+12.1)*sy];
  const unproject=([x,y])=>[x/sx-77,y/sy-12.1];
  function metricPolygon(polygon, precision=1000) {
    return polygon.map(ring=>ring.map(point=>project(point).map(value=>Math.round(value*precision)/precision)));
  }
  const cellSize=25;
  let polygonIndex=new Map(), lineIndex=new Map(), cache=new WeakMap(), footprintCache=new WeakMap();
  const parts=g=>g?.type==="Polygon" ? [g.coordinates] : g?.type==="MultiPolygon" ? g.coordinates : [];
  const key=(x,y)=>x+":"+y;
  function bounds(points) {
    const b=[Infinity,Infinity,-Infinity,-Infinity];
    for (const [x,y] of points) {
      b[0]=Math.min(b[0],x); b[1]=Math.min(b[1],y);
      b[2]=Math.max(b[2],x); b[3]=Math.max(b[3],y);
    }
    return b;
  }
  function visit(b,pad,callback) {
    for(let x=Math.floor((b[0]-pad)/cellSize);x<=Math.floor((b[2]+pad)/cellSize);x++)
      for(let y=Math.floor((b[1]-pad)/cellSize);y<=Math.floor((b[3]+pad)/cellSize);y++) callback(key(x,y));
  }
  function insert(index,b,pad,record) {
    visit(b,pad,k=>{if(!index.has(k)) index.set(k,[]); index.get(k).push(record);});
  }
  function nearby(index,b,pad) {
    const records=new Set();
    visit(b,pad,k=>{for(const r of index.get(k)||[]) records.add(r);});
    return records;
  }
  // Length of a parallel source segment overlapping an edge, measured in meters.
  function overlap(a,b,c,d,tolerance) {
    const dx=b[0]-a[0],dy=b[1]-a[1],length=Math.hypot(dx,dy);
    const vx=d[0]-c[0],vy=d[1]-c[1],other=Math.hypot(vx,vy);
    if(length<0.01||other<0.01) return null;
    const ux=dx/length,uy=dy/length;
    if(Math.abs((ux*vx+uy*vy)/other)<0.95) return null;
    const t1=(c[0]-a[0])*ux+(c[1]-a[1])*uy;
    const t2=(d[0]-a[0])*ux+(d[1]-a[1])*uy;
    const lo=Math.max(0,Math.min(t1,t2)),hi=Math.min(length,Math.max(t1,t2));
    if(hi<=lo||Math.abs(t2-t1)<1e-8) return null;
    const t=(lo+hi)/2,f=(t-t1)/(t2-t1);
    const distance=Math.hypot(c[0]+f*vx-a[0]-t*ux,c[1]+f*vy-a[1]-t*uy);
    return distance<=tolerance ? [lo,hi] : null;
  }
  function covered(intervals) {
    let end=-Infinity,total=0;
    for(const [lo,hi] of intervals.sort((a,b)=>a[0]-b[0])) {
      total+=Math.max(0,hi-Math.max(lo,end)); end=Math.max(end,hi);
    }
    return total;
  }
  function classify(rings) {
    const scores={3:0,5:0};
    const conditions={3:new Set(),5:new Set()};
    for(const ring of rings) for(let i=1;i<ring.length;i++) {
      const a=ring[i-1],b=ring[i],intervals={3:[],5:[]};
      for(const line of nearby(lineIndex,bounds([a,b]),0.6)) {
        const match=overlap(a,b,line.a,line.b,0.5);
        if(match) {
          intervals[line.width].push(match);
          conditions[line.width].add(line.newOnly);
        }
      }
      for(const width of [3,5]) scores[width]+=covered(intervals[width]);
    }
    const best=scores[3]>scores[5]?3:5, other=best===3?5:3;
    const width=scores[best]>=1 && scores[best]>=scores[other]*1.8 ? best : null;
    return {width,newOnly:width != null && conditions[width].size===1 && conditions[width].has(true)};
  }
  // Some source polygons have no ANCHO or matching line. Estimate the width
  // of elongated strips from the minimum width of their convex hull.
  function stripWidth(ring) {
    const points=ring.slice(0,-1).sort((a,b)=>a[0]-b[0] || a[1]-b[1]);
    if(points.length<3) return null;
    const cross=(a,b,c)=>(b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]);
    function half(list) {
      const h=[];
      for(const p of list) {
        while(h.length>=2 && cross(h.at(-2),h.at(-1),p)<=0) h.pop();
        h.push(p);
      }
      return h.slice(0,-1);
    }
    const hull=[...half(points),...half([...points].reverse())];
    let width=Infinity,length=0;
    for(let i=0;i<hull.length;i++) {
      const a=hull[i],b=hull[(i+1)%hull.length],dx=b[0]-a[0],dy=b[1]-a[1],len=Math.hypot(dx,dy);
      if(!len) continue;
      let lo=Infinity,hi=-Infinity,low=Infinity,high=-Infinity;
      for(const p of hull) {
        const x=((p[0]-a[0])*dx+(p[1]-a[1])*dy)/len;
        const y=((p[0]-a[0])*dy-(p[1]-a[1])*dx)/len;
        lo=Math.min(lo,x); hi=Math.max(hi,x); low=Math.min(low,y); high=Math.max(high,y);
      }
      if(high-low<width) {width=high-low;length=hi-lo;}
    }
    if(length<width*1.5) return null;
    return [3,5].find(w=>Math.abs(width-w)<=0.35) ?? null;
  }
  function init(lines,polygons) {
    polygonIndex=new Map(); lineIndex=new Map(); cache=new WeakMap(); footprintCache=new WeakMap();
    for(const feature of lines?.features||[]) {
      const width=Number(String(feature.properties?.ANCHO||"").match(/^\s*([35])\s*metros/i)?.[1]);
      if(!width) continue;
      const g=feature.geometry;
      const paths=g?.type==="LineString"?[g.coordinates]:g?.type==="MultiLineString"?g.coordinates:[];
      for(const path of paths) for(let i=1;i<path.length;i++) {
        const a=project(path[i-1]),b=project(path[i]);
        insert(lineIndex,bounds([a,b]),0.6,{a,b,width,newOnly:/solo obra nueva/i.test(feature.properties.ANCHO)});
      }
    }
    for(const feature of polygons?.features||[]) for(const polygon of parts(feature.geometry)) {
      const rings=polygon.map(r=>r.map(project));
      const box=bounds(rings.flat());
      const classification=classify(rings);
      if(!classification.width && feature.properties?.["CATEGORÍA"]==="Con usos compatibles") {
        classification.width=stripWidth(rings[0]);
        // Broad areas in the same source layer have no verified setback width.
        if(!classification.width) continue;
      }
      insert(polygonIndex,box,0,{coordinates:polygon,...classification});
    }
  }
  function areaRing(ring) {
    if(!ring.length) return 0;
    const [x,y]=project(ring[0]);
    const p=ring.map(project);
    let area=0;
    for(let i=1;i<p.length;i++) area+=(p[i-1][0]-x)*(p[i][1]-y)-(p[i][0]-x)*(p[i-1][1]-y);
    return Math.abs(area/2);
  }
  function forFeature(feature) {
    if(cache.has(feature)) return cache.get(feature);
    const lotParts=parts(feature.geometry);
    const box=bounds(lotParts.flat(2).map(project));
    const bands=[];
    for(const record of nearby(polygonIndex,box,0)) {
      const intersection=polygonClipping.intersection(lotParts.map(p=>metricPolygon(p)),[metricPolygon(record.coordinates)]);
      const geographic=intersection.map(poly=>poly.map(ring=>ring.map(unproject)));
      const valid=geographic.filter(poly=>areaRing(poly[0])-poly.slice(1).reduce((s,r)=>s+areaRing(r),0)>0.15);
      if(!valid.length) continue;
      bands.push({width:record.width,newOnly:record.newOnly,sourceCoordinates:record.coordinates,
        geometry:{type:"MultiPolygon",coordinates:valid}});
    }
    const fronts=[];
    for(const [part,polygon] of lotParts.entries()) {
      const ring=polygon[0].map(project);
      for(let i=1;i<ring.length;i++) {
        const a=ring[i-1],b=ring[i],length=Math.hypot(b[0]-a[0],b[1]-a[1]);
        if(length<0.5) continue;
        for(const band of bands) {
          if(!band.width) continue;
          const intervals=[];
          for(const poly of parts(band.geometry)) for(const boundary of poly) {
            const points=boundary.map(project);
            for(let j=1;j<points.length;j++) {
              const hit=overlap(a,b,points[j-1],points[j],0.35);
              if(hit) intervals.push(hit);
            }
          }
          const support=covered(intervals);
          // The short ends of a setback strip also touch side boundaries.
          // A frontage must extend substantially beyond the strip's depth.
          if(support>=Math.max(2,band.width*1.3) && support/length>=0.45)
            fronts.push({part,edge:i-1,width:band.width,newOnly:band.newOnly,support,
              u:[(b[0]-a[0])/length,(b[1]-a[1])/length]});
        }
      }
    }
    fronts.sort((a,b)=>b.support-a.support);
    const selected=[];
    for(const front of fronts) {
      if(selected.some(f=>f.part===front.part && f.edge===front.edge)) continue;
      if(selected.some(f=>f.part===front.part && Math.abs(f.u[0]*front.u[0]+f.u[1]*front.u[1])>0.85)) continue;
      selected.push(front);
      if(selected.length===2) break;
    }
    const widths=[...new Set(bands.map(b=>b.width).filter(Boolean))].sort((a,b)=>a-b);
    const result={bands,fronts:selected,width:selected[0]?.width??(widths.length===1?widths[0]:null),
      widths,newOnly:bands.length>0 && bands.every(b=>b.newOnly),
      status:selected.length>1?"corner":widths.length===1?"matched":bands.length?"review":"none"};
    cache.set(feature,result);
    return result;
  }
  function footprint(geometry,bands) {
    if(!bands.length) return geometry;
    for(const precision of [1000,100]) {
      try {
        const result=polygonClipping.difference(parts(geometry).map(p=>metricPolygon(p,precision)),
          ...bands.map(b=>[metricPolygon(b.sourceCoordinates,precision)]));
        return {type:"MultiPolygon",coordinates:result.map(poly=>poly.map(ring=>ring.map(unproject)))};
      } catch(error) {
        if(precision===100) console.warn("No se pudo calcular la huella del lote.",error);
      }
    }
    return {type:"MultiPolygon",coordinates:[]};
  }
  function buildableForFeature(feature) {
    if(!footprintCache.has(feature)) {
      const bands=forFeature(feature).bands;
      const allowed=footprint(feature.geometry,bands);
      footprintCache.set(feature,bands.length ? cleanFootprint(allowed) : allowed);
    }
    return footprintCache.get(feature);
  }
  function sloFootprint(feature) {
    return buildableForFeature(feature);
  }
  function cleanFootprint(allowed) {
    // A narrow remnant between cadastral boundaries can produce a full-height
    // wall. Open the roof outline by 0.30 m, then clip it back to the exact roof.
    const C=ClipperLib;
    const paths=parts(allowed).flatMap(polygon=>polygon.map((ring,index)=>{
      const path=ring.slice(0,-1).map(point=>{
        const [x,y]=project(point);
        return {X:Math.round(x*1000),Y:Math.round(y*1000)};
      });
      if(C.Clipper.Orientation(path)!==(index===0)) path.reverse();
      return path;
    }));
    function offset(input,delta) {
      const engine=new C.ClipperOffset(2);
      engine.AddPaths(input,C.JoinType.jtMiter,C.EndType.etClosedPolygon);
      const result=[];
      engine.Execute(result,delta);
      return result;
    }
    const opened=offset(offset(paths,-300),300);
    const clip=new C.Clipper();
    clip.AddPaths(opened,C.PolyType.ptSubject,true);
    clip.AddPaths(paths,C.PolyType.ptClip,true);
    const tree=new C.PolyTree();
    clip.Execute(C.ClipType.ctIntersection,tree,C.PolyFillType.pftNonZero,C.PolyFillType.pftNonZero);
    const cleaned=C.JS.PolyTreeToExPolygons(tree).map(({outer,holes})=>
      [outer,...holes].map(path=>[...path,path[0]].map(p=>unproject([p.X/1000,p.Y/1000]))));
    const polygons=cleaned.filter(polygon=>
      areaRing(polygon[0])-polygon.slice(1).reduce((sum,ring)=>sum+areaRing(ring),0)>0.25);
    return {type:"MultiPolygon",coordinates:polygons};
  }
  function restrict(feature,geometry) {
    const allowed=buildableForFeature(feature);
    if(!allowed.coordinates.length || !geometry) return null;
    for(const precision of [1000,100]) {
      try {
        const result=polygonClipping.intersection(parts(allowed).map(p=>metricPolygon(p,precision)),
          parts(geometry).map(p=>metricPolygon(p,precision)));
        return result.length ? {type:"MultiPolygon",coordinates:result.map(p=>p.map(r=>r.map(unproject)))} : null;
      } catch(error) {
        if(precision===100) console.warn("No se pudo ajustar la huella a los retiros.",error);
      }
    }
    return null;
  }
  function labelPoint(geometry) {
    const polygon=parts(geometry).slice().sort((a,b)=>
      areaRing(b[0])-areaRing(a[0]))[0];
    if(!polygon) return null;
    const box=bounds(polygon[0].map(project));
    let best=null, longest=0;
    for(const fraction of [0.5,0.35,0.65,0.2,0.8]) {
      const y=box[1]+(box[3]-box[1])*fraction, crossings=[];
      for(const ring of polygon) {
        const points=ring.map(project);
        for(let i=1;i<points.length;i++) {
          const a=points[i-1],b=points[i];
          if((a[1]>y)!==(b[1]>y)) crossings.push(a[0]+(y-a[1])*(b[0]-a[0])/(b[1]-a[1]));
        }
      }
      crossings.sort((a,b)=>a-b);
      for(let i=1;i<crossings.length;i+=2) {
        const length=crossings[i]-crossings[i-1];
        if(length>longest) {longest=length;best=unproject([(crossings[i]+crossings[i-1])/2,y]);}
      }
    }
    return best || polygon[0][0];
  }
  return {init,forFeature,footprint,buildableForFeature,sloFootprint,restrict,labelPoint};
})();
if(typeof module!=="undefined" && module.exports) module.exports=Retiros;
