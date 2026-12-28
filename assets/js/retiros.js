// Associate the supplied setback lines with cadastral boundaries.
const Retiros = (() => {
  const origin = [-77, -12.1];
  const sx = 111320 * Math.cos(origin[1] * Math.PI / 180), sy = 111320;
  const project = ([x,y]) => [(x-origin[0])*sx, (y-origin[1])*sy];
  const polygons = (g) => g?.type === "Polygon" ? [g.coordinates] : g?.type === "MultiPolygon" ? g.coordinates : [];
  const key = (x,y) => `${x}:${y}`;
  const size = 25, radius = 10;
  let index = new Map(), cache = new WeakMap();
  function init(collection) {
    index = new Map(); cache = new WeakMap();
    for (const feature of collection?.features || []) {
      const p = feature.properties || {}, label = String(p.ANCHO || "");
      const width = Number(label.match(/^\s*([35])\s*metros/i)?.[1]);
      if (!width) continue;
      const g = feature.geometry;
      const lines = g?.type === "LineString" ? [g.coordinates] : g?.type === "MultiLineString" ? g.coordinates : [];
      for (const line of lines) for (let i=1; i<line.length; i++) {
        const a=project(line[i-1]), b=project(line[i]);
        if (Math.hypot(b[0]-a[0], b[1]-a[1]) < 0.01) continue;
        const segment = {a,b,width, newOnly: /solo obra nueva/i.test(label), compatibility: p["USOS COMPA"] || ""};
        for (let x=Math.floor(Math.min(a[0],b[0])/size); x<=Math.floor(Math.max(a[0],b[0])/size); x++)
          for (let y=Math.floor(Math.min(a[1],b[1])/size); y<=Math.floor(Math.max(a[1],b[1])/size); y++) {
            const k=key(x,y);
            if (!index.has(k)) index.set(k, []);
            index.get(k).push(segment);
          }
      }
    }
  }
  function forFeature(feature) {
    if (cache.has(feature)) return cache.get(feature);
    const rings = polygons(feature.geometry).map((p) => p[0].map(project));
    const scores = new Map();
    const edges = [];
    for (const [part, ring] of rings.entries()) for (let i=1; i<ring.length; i++) {
      const a=ring[i-1], b=ring[i], dx=b[0]-a[0], dy=b[1]-a[1], len=Math.hypot(dx,dy);
      if (len < 0.15) continue;
      const u=[dx/len,dy/len], nearby = new Set();
      for (let x=Math.floor((Math.min(a[0],b[0])-radius)/size); x<=Math.floor((Math.max(a[0],b[0])+radius)/size); x++)
        for (let y=Math.floor((Math.min(a[1],b[1])-radius)/size); y<=Math.floor((Math.max(a[1],b[1])+radius)/size); y++)
          for (const s of index.get(key(x,y)) || []) nearby.add(s);
      // Count only segments that run along a parcel boundary.
      const edgeMatches = new Map();
      for (const s of nearby) {
        const vx=s.b[0]-s.a[0], vy=s.b[1]-s.a[1], sl=Math.hypot(vx,vy);
        if (Math.abs((vx*u[0]+vy*u[1])/sl) < 0.85) continue;
        const t1=(s.a[0]-a[0])*u[0]+(s.a[1]-a[1])*u[1];
        const t2=(s.b[0]-a[0])*u[0]+(s.b[1]-a[1])*u[1];
        const lo=Math.max(0,Math.min(t1,t2)), hi=Math.min(len,Math.max(t1,t2));
        if (hi-lo < 0.01 || Math.abs(t2-t1) < 1e-9) continue;
        const t=(lo+hi)/2, f=(t-t1)/(t2-t1);
        const distance=Math.hypot(s.a[0]+f*vx-a[0]-t*u[0], s.a[1]+f*vy-a[1]-t*u[1]);
        if (distance > radius) continue;
        const k=`${s.width}:${s.newOnly}`;
        const entry=edgeMatches.get(k) || {width:s.width,newOnly:s.newOnly, intervals:[]};
        entry.intervals.push([lo,hi,distance]); edgeMatches.set(k,entry);
      }
      const matches = [];
      for (const [k, entry] of edgeMatches) {
        // Merge overlapping line fragments to avoid counting the same frontage twice.
        const intervals=entry.intervals.sort((x,y)=>x[0]-y[0]);
        let end=-Infinity, support=0, weighted=0;
        for (const [lo,hi,d] of intervals) {
          const length=Math.max(0,hi-Math.max(lo,end));
          support+=length; weighted+=length*d; end=Math.max(end,hi);
        }
        const result=scores.get(k) || {width:entry.width,newOnly:entry.newOnly,support:0,weighted:0};
        result.support+=support; result.weighted+=weighted; scores.set(k,result);
        if (support >= 2 && support >= len * 0.55 && weighted / support <= 3)
          matches.push({part, edge:i-1, u, support, width:entry.width, newOnly:entry.newOnly, distance:weighted/support});
      }
      matches.sort((a,b)=>a.distance-b.distance);
      if (matches.length && !matches.some(m=>m.width!==matches[0].width && m.distance-matches[0].distance<1))
        edges.push(matches[0]);
    }
    const candidates=[...scores.values()].filter((s)=>s.support>=2)
      .map((s)=>({...s,distance:s.weighted/s.support}))
      .sort((a,b)=>a.distance-b.distance || b.support-a.support);
    const best=candidates[0];
    // Different widths within 3 m of the best match require review.
    const alternatives=best ? candidates.filter((c)=>c.distance-best.distance<3) : [];
    const widths=[...new Set(alternatives.map((c)=>c.width))].sort((a,b)=>a-b);
    const status = !best ? "none" : widths.length>1 ? "ambiguous" : best.distance>3 ? "review" : "matched";
    edges.sort((a,b)=>b.support-a.support || a.distance-b.distance);
    const first=edges[0];
    const second=first && edges.find(e=>e.part===first.part && Math.abs(e.u[0]*first.u[0]+e.u[1]*first.u[1])<0.85);
    const fronts=second ? [first,second] : [];
    const result={fronts,status:second ? "corner" : status,
      width: status==="matched" ? widths[0] : null, widths,
      newOnly: alternatives.length>0 && alternatives.every((c)=>c.newOnly),
      distance:best?.distance ?? null};
    cache.set(feature,result); return result;
  }
  return {init,forFeature};
})();
if (typeof module !== "undefined" && module.exports) module.exports = Retiros;
