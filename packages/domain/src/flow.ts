// Traffic routing on the telecom graph (landing stations joined by cables and land links, each direction with its own capacity).
// Capacity-aware: demands are placed largest first, each as a min-cost flow on what capacity is left (a sequential heuristic for
// the multi-commodity problem, not an optimum). Naive: every demand on its single shortest path, ignoring capacity, which is what
// plain shortest-path routing does before traffic engineering reacts.
import { dijkstra, minCostFlow, type Arc } from "./graph.ts";
import { isLink, type Asset, type Network } from "./network.ts";

/** Engineering target: links are filled to 80% before any traffic is allowed into the last 20%. */
export const HEADROOM = 0.8;

export interface LinkLoad { id: string; capacityTbps: number; loadAB: number; loadBA: number; util: number }
export interface DemandResult { id: string; label: string; tbps: number; sentTbps: number; unservedTbps: number; latencyMs: number | null }
export interface Routing { links: Record<string, LinkLoad>; demands: DemandResult[]; unservedTbps: number; servedShare: number; totalTbps: number }

export function telecom(n: Network, down: Set<string>) {
  const idx = new Map(n.nodes.map((x, i) => [x, i]));
  const links = n.assets.filter((a) => isLink(a) && !down.has(a.id) && !down.has(a.from!) && !down.has(a.to!) && idx.has(a.from!) && idx.has(a.to!));
  return { idx, links };
}

export function routeCapacityAware(n: Network, down: Set<string>, capScale: Record<string, number> = {}): Routing {
  const { idx, links } = telecom(n, down);
  const N = n.nodes.length;
  const rem = new Map<string, number>();
  for (const l of links) { rem.set(`${l.id}>`, l.capacityTbps! * (capScale[l.id] ?? 1)); rem.set(`${l.id}<`, l.capacityTbps! * (capScale[l.id] ?? 1)); }
  const loads: Record<string, LinkLoad> = Object.fromEntries(links.map((l) => [l.id, { id: l.id, capacityTbps: l.capacityTbps! * (capScale[l.id] ?? 1), loadAB: 0, loadBA: 0, util: 0 }]));
  const order = [...n.demands].sort((a, b) => b.tbps - a.tbps || a.id.localeCompare(b.id));
  const sent = new Map<string, { tbps: number; cost: number }>(order.map((d) => [d.id, { tbps: 0, cost: 0 }]));
  // two passes: first keep every link under the 80% engineering target, then let what did not fit use the last 20%
  for (const target of [HEADROOM, 1]) {
    for (const d of order) {
      const s = idx.get(d.from), t = idx.get(d.to);
      const got = sent.get(d.id)!;
      if (s === undefined || t === undefined || down.has(d.from) || down.has(d.to) || got.tbps >= d.tbps - 1e-9) continue;
      const arcs: Arc[] = [];
      for (const l of links) {
        const reserve = (1 - target) * loads[l.id].capacityTbps;
        arcs.push({ from: idx.get(l.from!)!, to: idx.get(l.to!)!, cap: Math.max(0, rem.get(`${l.id}>`)! - reserve), cost: l.latencyMs!, id: `${l.id}>` });
        arcs.push({ from: idx.get(l.to!)!, to: idx.get(l.from!)!, cap: Math.max(0, rem.get(`${l.id}<`)! - reserve), cost: l.latencyMs!, id: `${l.id}<` });
      }
      const r = minCostFlow(N, arcs, s, t, d.tbps - got.tbps);
      arcs.forEach((a, k) => {
        const f = r.arcFlow[k];
        if (f <= 1e-9) return;
        rem.set(a.id, rem.get(a.id)! - f);
        const L = loads[a.id.slice(0, -1)];
        if (a.id.endsWith(">")) L.loadAB += f; else L.loadBA += f;
      });
      got.tbps += r.sent; got.cost += r.cost;
    }
  }
  const out: DemandResult[] = order.map((d) => { const g = sent.get(d.id)!; return { id: d.id, label: d.label, tbps: d.tbps, sentTbps: g.tbps, unservedTbps: Math.max(0, d.tbps - g.tbps), latencyMs: g.tbps > 1e-9 ? g.cost / g.tbps : null }; });
  return finish(loads, out, n);
}

export function routeShortestPath(n: Network, down: Set<string>): Routing {
  const { idx, links } = telecom(n, down);
  const N = n.nodes.length;
  const adj: { to: number; w: number; arc: number }[][] = Array.from({ length: N }, () => []);
  links.forEach((l, k) => { adj[idx.get(l.from!)!].push({ to: idx.get(l.to!)!, w: l.latencyMs!, arc: 2 * k }); adj[idx.get(l.to!)!].push({ to: idx.get(l.from!)!, w: l.latencyMs!, arc: 2 * k + 1 }); });
  const loads: Record<string, LinkLoad> = Object.fromEntries(links.map((l) => [l.id, { id: l.id, capacityTbps: l.capacityTbps!, loadAB: 0, loadBA: 0, util: 0 }]));
  const cache = new Map<number, ReturnType<typeof dijkstra>>();
  const out: DemandResult[] = [];
  for (const d of n.demands) {
    const s = idx.get(d.from), t = idx.get(d.to);
    if (s === undefined || t === undefined || down.has(d.from) || down.has(d.to)) { out.push({ id: d.id, label: d.label, tbps: d.tbps, sentTbps: 0, unservedTbps: d.tbps, latencyMs: null }); continue; }
    const sp = cache.get(s) ?? dijkstra(N, adj, s);
    cache.set(s, sp);
    if (sp.dist[t] === Infinity) { out.push({ id: d.id, label: d.label, tbps: d.tbps, sentTbps: 0, unservedTbps: d.tbps, latencyMs: null }); continue; }
    for (let v = t; v !== s; ) {
      const arc = sp.prev[v], l = links[arc >> 1];
      if (arc % 2 === 0) loads[l.id].loadAB += d.tbps; else loads[l.id].loadBA += d.tbps;
      v = arc % 2 === 0 ? idx.get(l.from!)! : idx.get(l.to!)!;
    }
    out.push({ id: d.id, label: d.label, tbps: d.tbps, sentTbps: d.tbps, unservedTbps: 0, latencyMs: sp.dist[t] });
  }
  return finish(loads, out, n);
}

function finish(loads: Record<string, LinkLoad>, demands: DemandResult[], n: Network): Routing {
  for (const L of Object.values(loads)) L.util = Math.max(L.loadAB, L.loadBA) / L.capacityTbps;
  const total = n.demands.reduce((s, d) => s + d.tbps, 0);
  const unserved = demands.reduce((s, d) => s + d.unservedTbps, 0);
  return { links: loads, demands, unservedTbps: unserved, servedShare: 1 - unserved / total, totalTbps: total };
}

/** Links running hot: at or above `threshold` of capacity in either direction. */
export const hotLinks = (r: Routing, threshold = 0.9) => Object.values(r.links).filter((l) => l.util >= threshold).sort((a, b) => b.util - a.util);

/** Capacity conservation check: per node, traffic in minus out equals what that node sends/receives (used by tests). */
export function conservation(n: Network, r: Routing, assets: Asset[] = n.assets) {
  const bal = new Map<string, number>(n.nodes.map((x) => [x, 0]));
  for (const L of Object.values(r.links)) {
    const a = assets.find((x) => x.id === L.id)!;
    bal.set(a.from!, bal.get(a.from!)! - L.loadAB + L.loadBA);
    bal.set(a.to!, bal.get(a.to!)! + L.loadAB - L.loadBA);
  }
  const byId = new Map(r.demands.map((d) => [d.id, d]));
  for (const d of n.demands) {
    const s = byId.get(d.id)!.sentTbps;
    bal.set(d.from, bal.get(d.from)! + s);
    bal.set(d.to, bal.get(d.to)! - s);
  }
  return Math.max(...[...bal.values()].map(Math.abs));
}
