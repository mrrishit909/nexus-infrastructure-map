// Geography on a unit sphere: great-circle distance, interpolation along routes, scene coordinates (y up, radius in Earth radii).
export const R_EARTH_KM = 6371;
const D = Math.PI / 180;

export interface LatLon { lat: number; lon: number }

export function distanceKm(a: LatLon, b: LatLon) {
  const dLat = (b.lat - a.lat) * D, dLon = (b.lon - a.lon) * D;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * D) * Math.cos(b.lat * D) * Math.sin(dLon / 2) ** 2;
  return 2 * R_EARTH_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Unit vector, scene frame: x toward lon 0 on the equator, y north, z toward lon -90 (three.js sphere texture convention). */
export function toVec(p: LatLon, r = 1): [number, number, number] {
  const la = p.lat * D, lo = p.lon * D;
  return [r * Math.cos(la) * Math.cos(lo), r * Math.sin(la), -r * Math.cos(la) * Math.sin(lo)];
}

export function fromVec(v: [number, number, number]): LatLon {
  const n = Math.hypot(v[0], v[1], v[2]);
  return { lat: Math.asin(v[1] / n) / D, lon: Math.atan2(-v[2], v[0]) / D };
}

/** Points along the great circle from a to b (inclusive), at most stepKm apart. */
export function greatCircle(a: LatLon, b: LatLon, stepKm = 200): LatLon[] {
  const va = toVec(a), vb = toVec(b);
  const ang = distanceKm(a, b) / R_EARTH_KM;
  const n = Math.max(1, Math.ceil((ang * R_EARTH_KM) / stepKm));
  if (ang < 1e-9) return [a, b];
  const out: LatLon[] = [];
  for (let i = 0; i <= n; i++) {
    const f = i / n, s = Math.sin(ang);
    const wa = Math.sin((1 - f) * ang) / s, wb = Math.sin(f * ang) / s;
    out.push(fromVec([wa * va[0] + wb * vb[0], wa * va[1] + wb * vb[1], wa * va[2] + wb * vb[2]]));
  }
  return out;
}

/** A route through waypoints, as one polyline. */
export function route(points: LatLon[], stepKm = 200): LatLon[] {
  const out: LatLon[] = [];
  for (let i = 0; i + 1 < points.length; i++) {
    const seg = greatCircle(points[i], points[i + 1], stepKm);
    out.push(...(i === 0 ? seg : seg.slice(1)));
  }
  return out;
}

export function lengthKm(poly: LatLon[]) {
  let s = 0;
  for (let i = 0; i + 1 < poly.length; i++) s += distanceKm(poly[i], poly[i + 1]);
  return s;
}
