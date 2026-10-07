// Graph algorithms on small dense-ish networks (tens to hundreds of nodes) and on large sparse ones (the million-edge test):
// Dijkstra, Dinic max-flow with min cut, min-cost flow by successive shortest paths with potentials, and Brandes betweenness.

export interface Arc { from: number; to: number; cap: number; cost: number; id: string }

/** Binary-heap Dijkstra over adjacency lists. Returns distance and predecessor arc per node. */
export function dijkstra(n: number, adj: { to: number; w: number; arc: number }[][], src: number) {
  const dist = new Float64Array(n).fill(Infinity), prev = new Int32Array(n).fill(-1);
  const heap: [number, number][] = [];
  const push = (d: number, v: number) => { heap.push([d, v]); let i = heap.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
  const pop = () => { const top = heap[0], last = heap.pop()!; if (heap.length) { heap[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let s = i; if (l < heap.length && heap[l][0] < heap[s][0]) s = l; if (r < heap.length && heap[r][0] < heap[s][0]) s = r; if (s === i) break; [heap[s], heap[i]] = [heap[i], heap[s]]; i = s; } } return top; };
  dist[src] = 0; push(0, src);
  while (heap.length) {
    const [d, u] = pop();
    if (d > dist[u]) continue;
    for (const e of adj[u]) { const nd = d + e.w; if (nd < dist[e.to]) { dist[e.to] = nd; prev[e.to] = e.arc; push(nd, e.to); } }
  }
  return { dist, prev };
}

/** Dinic max-flow on a directed residual graph. Returns the flow value, per-arc flow and the source side of a minimum cut. */
export function maxFlow(n: number, arcs: Arc[], s: number, t: number) {
  const head = new Int32Array(n).fill(-1), next: number[] = [], to: number[] = [], cap: number[] = [];
  const add = (u: number, v: number, c: number) => { to.push(v); cap.push(c); next.push(head[u]); head[u] = to.length - 1; };
  arcs.forEach((a) => { add(a.from, a.to, a.cap); add(a.to, a.from, 0); });
  const level = new Int32Array(n), it = new Int32Array(n);
  const bfs = () => {
    level.fill(-1); level[s] = 0;
    const q = [s];
    for (let h = 0; h < q.length; h++) { const u = q[h]; for (let e = head[u]; e >= 0; e = next[e]) if (cap[e] > 1e-12 && level[to[e]] < 0) { level[to[e]] = level[u] + 1; q.push(to[e]); } }
    return level[t] >= 0;
  };
  const dfs = (u: number, f: number): number => {
    if (u === t) return f;
    for (; it[u] >= 0; it[u] = next[it[u]]) {
      const e = it[u], v = to[e];
      if (cap[e] > 1e-12 && level[v] === level[u] + 1) { const d = dfs(v, Math.min(f, cap[e])); if (d > 0) { cap[e] -= d; cap[e ^ 1] += d; return d; } }
    }
    return 0;
  };
  let flow = 0;
  while (bfs()) { for (let i = 0; i < n; i++) it[i] = head[i]; let f; while ((f = dfs(s, Infinity)) > 0) flow += f; }
  const side = new Uint8Array(n);
  const q = [s]; side[s] = 1;
  for (let h = 0; h < q.length; h++) { const u = q[h]; for (let e = head[u]; e >= 0; e = next[e]) if (cap[e] > 1e-12 && !side[to[e]]) { side[to[e]] = 1; q.push(to[e]); } }
  const arcFlow = arcs.map((a, k) => a.cap - cap[2 * k]);
  const cut = arcs.filter((a) => side[a.from] && !side[a.to] && a.cap > 0);
  return { flow, arcFlow, cut, side };
}

/**
 * Min-cost flow from s to t of at most `need` units, by successive shortest paths with Johnson potentials (costs >= 0).
 * Returns the amount sent, its cost and per-arc flow.
 */
export function minCostFlow(n: number, arcs: Arc[], s: number, t: number, need: number) {
  const m = arcs.length;
  const cap = new Float64Array(2 * m), cost = new Float64Array(2 * m), to = new Int32Array(2 * m), from = new Int32Array(2 * m);
  const adj: number[][] = Array.from({ length: n }, () => []);
  arcs.forEach((a, k) => {
    cap[2 * k] = a.cap; cost[2 * k] = a.cost; to[2 * k] = a.to; from[2 * k] = a.from; adj[a.from].push(2 * k);
    cap[2 * k + 1] = 0; cost[2 * k + 1] = -a.cost; to[2 * k + 1] = a.from; from[2 * k + 1] = a.to; adj[a.to].push(2 * k + 1);
  });
  const pot = new Float64Array(n);
  let sent = 0, total = 0;
  while (sent < need - 1e-9) {
    const dist = new Float64Array(n).fill(Infinity), pe = new Int32Array(n).fill(-1), done = new Uint8Array(n);
    dist[s] = 0;
    // dense Dijkstra (n is small for routing; the million-edge test uses dijkstra() above)
    for (;;) {
      let u = -1;
      for (let i = 0; i < n; i++) if (!done[i] && dist[i] < Infinity && (u < 0 || dist[i] < dist[u])) u = i;
      if (u < 0) break;
      done[u] = 1;
      for (const e of adj[u]) if (cap[e] > 1e-9) { const nd = dist[u] + cost[e] + pot[u] - pot[to[e]]; if (nd < dist[to[e]] - 1e-12) { dist[to[e]] = nd; pe[to[e]] = e; } }
    }
    if (dist[t] === Infinity) break;
    for (let i = 0; i < n; i++) if (dist[i] < Infinity) pot[i] += dist[i];
    let f = need - sent;
    for (let v = t; v !== s; v = from[pe[v]]) f = Math.min(f, cap[pe[v]]);
    for (let v = t; v !== s; v = from[pe[v]]) { cap[pe[v]] -= f; cap[pe[v] ^ 1] += f; total += f * cost[pe[v]]; }
    sent += f;
  }
  const arcFlow = arcs.map((a, k) => a.cap - cap[2 * k]);
  return { sent, cost: total, arcFlow };
}

/** Brandes betweenness for weighted undirected graphs: share of shortest paths between node pairs that use each edge. */
export function edgeBetweenness(n: number, edges: { a: number; b: number; w: number }[], pairs?: [number, number][]) {
  const adj: { to: number; w: number; arc: number }[][] = Array.from({ length: n }, () => []);
  edges.forEach((e, k) => { adj[e.a].push({ to: e.b, w: e.w, arc: k }); adj[e.b].push({ to: e.a, w: e.w, arc: k }); });
  const bc = new Float64Array(edges.length);
  const wanted = pairs ? new Set(pairs.map(([a, b]) => `${a}:${b}`)) : null;
  for (let s = 0; s < n; s++) {
    // Dijkstra with path counts
    const dist = new Float64Array(n).fill(Infinity), sigma = new Float64Array(n), order: number[] = [], preds: { v: number; e: number }[][] = Array.from({ length: n }, () => []);
    dist[s] = 0; sigma[s] = 1;
    const done = new Uint8Array(n);
    for (;;) {
      let u = -1;
      for (let i = 0; i < n; i++) if (!done[i] && dist[i] < Infinity && (u < 0 || dist[i] < dist[u])) u = i;
      if (u < 0) break;
      done[u] = 1; order.push(u);
      for (const e of adj[u]) {
        const nd = dist[u] + e.w;
        if (nd < dist[e.to] - 1e-9) { dist[e.to] = nd; sigma[e.to] = sigma[u]; preds[e.to] = [{ v: u, e: e.arc }]; }
        else if (Math.abs(nd - dist[e.to]) <= 1e-9) { sigma[e.to] += sigma[u]; preds[e.to].push({ v: u, e: e.arc }); }
      }
    }
    const delta = new Float64Array(n);
    for (let i = order.length - 1; i >= 0; i--) {
      const w = order[i];
      const own = wanted ? (wanted.has(`${s}:${w}`) ? 1 : 0) : w !== s ? 1 : 0;
      for (const p of preds[w]) { const c = (sigma[p.v] / sigma[w]) * (own + delta[w]); bc[p.e] += c; delta[p.v] += c; }
    }
  }
  return bc;
}
