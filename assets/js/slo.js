// Spatial lookup for the supplied WGS84 SLO grid.
const SLO = (() => {
  let cache = new WeakMap();
  let cells = [];
  const polygons = (g) => g?.type === "Polygon" ? [g.coordinates]
    : g?.type === "MultiPolygon" ? g.coordinates : [];
  function bounds(g) {
    const b = [Infinity, Infinity, -Infinity, -Infinity];
    for (const polygon of polygons(g)) for (const ring of polygon) for (const [x, y] of ring) {
      b[0] = Math.min(b[0], x); b[1] = Math.min(b[1], y);
      b[2] = Math.max(b[2], x); b[3] = Math.max(b[3], y);
    }
    return b;
  }
  function overlaps(a, b) {
    return a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];
  }
  function insideRing([x, y], ring) {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const a = ring[i], b = ring[j];
      if ((a[1] > y) !== (b[1] > y) && x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0]) inside = !inside;
    }
    return inside;
  }
  function contains(g, p) {
    return polygons(g).some((rings) => insideRing(p, rings[0]) && !rings.slice(1).some((r) => insideRing(p, r)));
  }
  // Test positive-area intersection using horizontal scan lines. Include edge
  // crossing heights so thin intersections and polygon holes are handled.
  function polygonOverlap(a, b) {
    const edges = (rings) => rings.flatMap((r) => r.slice(1).map((p, i) => [r[i], p]));
    const ea = edges(a), eb = edges(b);
    const ys = [...a.flat(), ...b.flat()].map((p) => p[1]);
    const cross = (u, v) => u[0] * v[1] - u[1] * v[0];
    for (const [p, q] of ea) for (const [r, s] of eb) {
      const u = [q[0]-p[0], q[1]-p[1]], v = [s[0]-r[0], s[1]-r[1]];
      const d = cross(u, v);
      if (Math.abs(d) < 1e-12) continue;
      const w = [r[0]-p[0], r[1]-p[1]];
      const t = cross(w, v)/d, h = cross(w, u)/d;
      if (t > 0 && t < 1 && h > 0 && h < 1) ys.push(p[1] + t*u[1]);
    }
    ys.sort((x, y) => x-y);
    function intervals(e, y) {
      const xs = [];
      for (const [p, q] of e) if ((p[1] > y) !== (q[1] > y))
        xs.push(p[0] + (y-p[1])*(q[0]-p[0])/(q[1]-p[1]));
      xs.sort((x, z) => x-z);
      return xs;
    }
    for (let i = 1; i < ys.length; i++) {
      if (ys[i]-ys[i-1] < 1e-12) continue;
      const y = (ys[i]+ys[i-1])/2, x1 = intervals(ea, y), x2 = intervals(eb, y);
      for (let j = 0; j < x1.length; j += 2) for (let k = 0; k < x2.length; k += 2)
        if (Math.min(x1[j+1], x2[k+1]) - Math.max(x1[j], x2[k]) > 1e-12) return true;
    }
    return false;
  }
  function init(collection) {
    cache = new WeakMap();
    cells = (collection?.features || []).map((feature) => ({ feature, bounds: bounds(feature.geometry) }));
  }
  function forFeature(feature) {
    if (cache.has(feature)) return cache.get(feature);
    const b = bounds(feature.geometry);
    const matches = cells.filter((cell) => overlaps(b, cell.bounds) &&
      polygons(feature.geometry).some((a) => polygons(cell.feature.geometry).some((c) => polygonOverlap(a, c))))
      .map((cell) => cell.feature.properties);
    cache.set(feature, matches);
    return matches;
  }
  function atPoint(point) {
    return cells.filter(({feature, bounds: b}) => point[0] >= b[0] && point[0] <= b[2]
      && point[1] >= b[1] && point[1] <= b[3] && contains(feature.geometry, point)).map(({feature}) => feature.properties);
  }
  function limit(matches) {
    const heights = matches.map((p) => p.Altura_ml).filter((v) => v != null && v !== "" && Number.isFinite(Number(v)) && Number(v) >= 0).map(Number);
    return heights.length ? Math.min(...heights) : null;
  }
  return { init, forFeature, atPoint, limit };
})();
if (typeof module !== "undefined" && module.exports) module.exports = SLO;
