import { describe, expect, it } from "vitest";
import {
  generateNetwork, withPrivate, privateAssets, isLink, distanceKm, greatCircle, route, lengthKm, toVec, fromVec, dijkstra, maxFlow, minCostFlow, edgeBetweenness,
  routeCapacityAware, routeShortestPath, conservation, hotLinks, HEADROOM, model, simulate, downSet, dependents, runScenario, latencyShift, routingFor,
  worstNextFailure, degradedTbpsH, monteCarlo, sampleYear, criticality, cutSet, rankRemedies, REMEDIES, degradedTbps, impact, redundancy, rng, mulberry32, type Arc, type Network,
} from "../src/index.ts";

const n = generateNetwork();
const SCEN = [{ asset: "NX-14", start: 0, end: 240 }, { asset: "SUB-DJI-A", start: 1, end: 30 }];

describe("geography", () => {
  it("distances, great circles and round trips", () => {
    expect(distanceKm({ lat: 51.5, lon: -0.13 }, { lat: 40.71, lon: -74 })).toBeGreaterThan(5500);
    expect(distanceKm({ lat: 51.5, lon: -0.13 }, { lat: 40.71, lon: -74 })).toBeLessThan(5600);
    const gc = greatCircle({ lat: 0, lon: 0 }, { lat: 0, lon: 90 }, 500);
    expect(lengthKm(gc)).toBeCloseTo(distanceKm({ lat: 0, lon: 0 }, { lat: 0, lon: 90 }), 3);
    expect(greatCircle({ lat: 1, lon: 1 }, { lat: 1, lon: 1 })).toHaveLength(2);
    expect(route([{ lat: 0, lon: 0 }, { lat: 10, lon: 0 }, { lat: 10, lon: 10 }], 300).length).toBeGreaterThan(5);
    const r = rng(1);
    for (let i = 0; i < 200; i++) { const p = { lat: r.range(-89, 89), lon: r.range(-179, 179) }, q = fromVec(toVec(p, 2)); expect(q.lat).toBeCloseTo(p.lat, 9); expect(q.lon).toBeCloseTo(p.lon, 9); }
    expect(toVec({ lat: 0, lon: 90 }).map((x) => Math.round(x))).toEqual([0, 0, -1]); // three.js sphere texture convention
  });
});

describe("network integrity", () => {
  it("is deterministic, consistent and labelled synthetic", () => {
    expect(generateNetwork().assets[50]).toEqual(n.assets[50]);
    const ids = new Set(n.assets.map((a) => a.id));
    expect(ids.size).toBe(n.assets.length);
    for (const d of n.dependencies) { expect(ids.has(d.upstream)).toBe(true); expect(ids.has(d.downstream)).toBe(true); expect(d.weight).toBeGreaterThan(0); }
    for (const l of n.assets.filter(isLink)) { expect(n.nodes).toContain(l.from); expect(n.nodes).toContain(l.to); expect(l.capacityTbps).toBeGreaterThan(0); expect(l.latencyMs).toBeGreaterThan(0); }
    for (const d of n.demands) { expect(n.nodes).toContain(d.from); expect(n.nodes).toContain(d.to); }
    expect(n.assets.filter((a) => a.tenant)).toHaveLength(0);
    const p = withPrivate(n, "meridian");
    expect(p.assets.length).toBe(n.assets.length + privateAssets("meridian").assets.length);
    expect(withPrivate(n, null)).toBe(n);
  });
});

describe("graph algorithms", () => {
  // small graph with a known answer: two disjoint routes s-a-t (cap 3) and s-b-t (cap 2), plus a cross arc a->b (cap 1)
  const arcs: Arc[] = [
    { from: 0, to: 1, cap: 3, cost: 1, id: "sa" }, { from: 1, to: 3, cap: 2, cost: 1, id: "at" }, { from: 0, to: 2, cap: 2, cost: 5, id: "sb" },
    { from: 2, to: 3, cap: 3, cost: 1, id: "bt" }, { from: 1, to: 2, cap: 1, cost: 1, id: "ab" },
  ];
  it("max flow equals the min cut, and the cut separates s from t", () => {
    const r = maxFlow(4, arcs, 0, 3);
    expect(r.flow).toBe(5);
    expect(r.cut.reduce((s, a) => s + a.cap, 0)).toBe(5);
    expect(r.side[0]).toBe(1); expect(r.side[3]).toBe(0);
  });
  it("min-cost flow uses the cheap route first and matches brute force", () => {
    const r = minCostFlow(4, arcs, 0, 3, 4);
    expect(r.sent).toBe(4);
    // cheapest: 2 via s-a-t (cost 2 each), 1 via s-a-b-t (3), 1 via s-b-t (6) = 4 + 3 + 6 = 13
    expect(r.cost).toBe(13);
    expect(minCostFlow(4, arcs, 0, 3, 99).sent).toBe(5);
  });
  it("Dijkstra and betweenness on a path graph", () => {
    const adj = [[{ to: 1, w: 1, arc: 0 }], [{ to: 0, w: 1, arc: 0 }, { to: 2, w: 2, arc: 1 }], [{ to: 1, w: 2, arc: 1 }]];
    const d = dijkstra(3, adj, 0);
    expect([...d.dist]).toEqual([0, 1, 3]);
    const bc = edgeBetweenness(3, [{ a: 0, b: 1, w: 1 }, { a: 1, b: 2, w: 2 }]);
    expect([...bc]).toEqual([4, 4]); // each edge lies on the paths 0-1 / 1-2 and 0-2, counted in both directions
    expect([...edgeBetweenness(3, [{ a: 0, b: 1, w: 1 }, { a: 1, b: 2, w: 2 }], [[0, 2]])]).toEqual([1, 1]);
  });
});

describe("routing", () => {
  const base = routeCapacityAware(n, new Set());
  it("baseline serves everything within the 80% engineering target, and conserves traffic", () => {
    expect(base.unservedTbps).toBe(0);
    expect(Math.max(...Object.values(base.links).map((l) => l.util))).toBeLessThanOrEqual(HEADROOM + 1e-9);
    expect(conservation(n, base)).toBeLessThan(1e-6);
  });
  it("after any single cable cut: capacity is never exceeded and traffic is conserved", () => {
    for (const l of n.assets.filter(isLink)) {
      const r = routeCapacityAware(n, new Set([l.id]));
      for (const L of Object.values(r.links)) expect(L.util).toBeLessThanOrEqual(1 + 1e-9);
      expect(r.links[l.id]).toBeUndefined();
      expect(conservation(n, r)).toBeLessThan(1e-6);
    }
  });
  it("naive shortest-path routing overloads alternates that capacity-aware routing keeps in bounds", () => {
    const cut = new Set(["NX-14"]);
    const naive = routeShortestPath(n, cut), aware = routeCapacityAware(n, cut);
    expect(hotLinks(naive, 1.0001).length).toBeGreaterThan(0);
    expect(hotLinks(aware, 1.0001)).toHaveLength(0);
    expect(conservation(n, naive)).toBeLessThan(1e-6);
    expect(routeShortestPath(n, new Set(["LS-FRA"])).demands.find((d) => d.id === "fra>vab")!.unservedTbps).toBeGreaterThan(0);
    expect(routeCapacityAware(n, new Set(), { "NX-01": 0.5 }).links["NX-01"].capacityTbps).toBe(90);
  });
});

describe("cascade", () => {
  const m = model(n);
  it("power loss -> generators -> exhaustion -> loss of cables -> restoration, with causes", () => {
    const { events } = simulate(m, [{ asset: "SUB-DJI-A", start: 1, end: 30 }], 48, 1);
    const at = (id: string, kind: string) => events.find((e) => e.asset === id && e.kind === kind);
    expect(at("LS-DJI", "on_backup")?.t).toBe(1);
    expect(at("LS-DJI", "on_backup")?.cause).toBe("SUB-DJI-A");
    expect(at("LS-DJI", "backup_exhausted")?.t).toBe(13);
    expect(at("NX-15", "lost_supply")?.cause).toBe("LS-DJI");
    expect(at("LS-DJI", "restored")?.t).toBe(30);
    expect(at("NX-15", "restored")?.t).toBe(30);
  });
  it("redundant feeds hold; mutual-feed cycles do not loop or fail spuriously", () => {
    // Frankfurt has two substations feeding each other and every data centre: losing one changes nothing downstream
    const { snapshots } = simulate(m, [{ asset: "SUB-FRA-A", start: 0, end: 10 }], 24, 1);
    expect([...downSet(snapshots[0])]).toEqual(["SUB-FRA-A"]);
    // the plant alone: each substation keeps its 0.3 grid tie, above the 0.25 threshold
    expect([...downSet(simulate(m, [{ asset: "PLANT-FRA", start: 0, end: 10 }], 24, 1).snapshots[0])]).toEqual(["PLANT-FRA"]);
    // both substations: the cycle collapses and everything they feed goes (data centres after their 72 h generators)
    const both = simulate(m, [{ asset: "SUB-FRA-A", start: 0, end: 200 }, { asset: "SUB-FRA-B", start: 0, end: 200 }], 100, 1);
    expect(downSet(both.snapshots.at(-1)!).has("DC-FRA-1")).toBe(true);
    expect(dependents(m, "SUB-FRA-A")).toContain("DC-FRA-1");
    expect(dependents(m, "NX-01")).toEqual([]);
  });
  it("replays identically for a fixed seed; generator start failures depend on the seed", () => {
    const a = runScenario(n, SCEN, 48, 5), b = runScenario(n, SCEN, 48, 5);
    expect(a.events).toEqual(b.events);
    expect(a.stages.map((s) => s.down)).toEqual(b.stages.map((s) => s.down));
    const outcomes = new Set(Array.from({ length: 60 }, (_, s) => simulate(m, [{ asset: "SUB-DJI-A", start: 0, end: 30 }], 48, s).events.find((e) => e.asset === "LS-DJI")!.kind));
    expect(outcomes).toEqual(new Set(["on_backup", "lost_supply"])); // with 60 seeds at 3%, at least one generator fails to start
  });
});

describe("the demo scenario", () => {
  const r = runScenario(n, SCEN, 48, 1);
  it("reroutes the Red Sea cut within capacity, then runs the Atlantic and Pacific into their reserve when Djibouti goes dark", () => {
    expect(r.stages[0].hot.map((h) => h.id)).toEqual(expect.arrayContaining(["NX-08", "NX-09"]));
    const dark = r.stages.find((s) => s.t === 13)!;
    expect(dark.down).toEqual(expect.arrayContaining(["LS-DJI", "NX-11", "NX-15", "NX-16"]));
    expect(dark.hot.length).toBeGreaterThan(2);
    expect(dark.routing.unservedTbps).toBe(0);
    const fs = latencyShift(r.baseline, dark.routing).find((x) => x.id === "fra>sin")!;
    expect(fs.after!).toBeGreaterThan(fs.before! * 1.5);
    expect(degradedTbps(r.baseline, dark.routing)).toBeGreaterThan(degradedTbps(r.baseline, r.stages[0].routing));
    expect(r.stages.at(-1)!.down).toEqual(["NX-14"]);
  });
});

describe("escalation search", () => {
  it("finds the single-feed substation whose loss hurts most on top of the Red Sea cut (Bude), and ranks the rest", () => {
    const r = worstNextFailure(n, [{ asset: "NX-14", start: 0, end: 240 }], 1, 1);
    expect(r.candidates).toBe(19);
    expect(r.best!.id).toBe("SUB-BUD-A");
    for (let i = 1; i < r.ranked.length; i++) expect(r.ranked[i - 1].degradedTbpsH).toBeGreaterThanOrEqual(r.ranked[i].degradedTbpsH);
    const full = runScenario(n, [{ asset: "NX-14", start: 0, end: 240 }, { asset: "SUB-BUD-A", start: 1, end: 30 }], 48, 1);
    const dark = full.stages.find((s) => s.down.includes("LS-BUD"))!;
    expect(dark.t).toBe(13);
    expect(dark.routing.unservedTbps).toBeGreaterThan(100);
    expect(degradedTbpsH(full)).toBeGreaterThan(degradedTbpsH(runScenario(n, [{ asset: "NX-14", start: 0, end: 240 }], 48, 1)));
  });
});

describe("resilience", () => {
  it("Monte Carlo is reproducible and its interval covers the mean", () => {
    const a = monteCarlo(n, 30, 4), b = monteCarlo(n, 30, 4);
    expect(a.perYear).toEqual(b.perYear);
    expect(a.ci90[0]).toBeLessThan(a.meanTbpsH); expect(a.ci90[1]).toBeGreaterThan(a.meanTbpsH);
    expect(a.p95).toBeGreaterThanOrEqual(a.p50);
    // sampled failure counts match the configured rates (Poisson mean) over many years
    const cable = n.assets.find((x) => x.id === "NX-16")!;
    let k = 0; for (let y = 0; y < 3000; y++) k += sampleYear([cable], y, 9).length;
    expect(k / 3000).toBeCloseTo(cable.annualFailureRate, 1);
  });
  it("common random numbers: an asset's failures do not change when the network is modified", () => {
    const v = REMEDIES[0].apply(n);
    const pick = (as: typeof n.assets) => sampleYear(as, 17, 11).filter((f) => f.asset === "NX-14");
    expect(pick(v.assets)).toEqual(pick(n.assets));
  });
  it("criticality ranks the Arabian Sea cables first; redundancy explains zero-impact assets", () => {
    const c = criticality(n);
    expect(c[0].type).toBe("submarine_cable");
    expect(c.find((x) => x.id === "SUB-FRA-A")!.impactTbpsH).toBe(0);
    expect(redundancy(n, n.assets.find((x) => x.id === "SUB-FRA-A")!)).toBeGreaterThanOrEqual(1);
    expect(redundancy(n, n.assets.find((x) => x.id === "SUB-DJI-A")!)).toBe(0);
    expect(redundancy(n, n.assets.find((x) => x.id === "PIPE-1")!)).toBe(0);
    expect(redundancy(n, n.assets.find((x) => x.id === "DC-FRA-1")!)).toBe(Infinity);
  });
  it("cut-sets: the Europe-East Asia cut is the cables the demo stresses", () => {
    const c = cutSet(n, "europe", "east_asia");
    expect(c.capacityTbps).toBeGreaterThan(c.demandTbps);
    expect(c.links.length).toBeGreaterThan(0);
  });
  it("remedies: applied variants differ only where intended, and the ranking is per dollar", () => {
    const v = REMEDIES.find((r) => r.id === "mrs-second-feed")!.apply(n);
    expect(v.dependencies.length).toBe(n.dependencies.length + 1);
    expect(n.dependencies.some((d) => d.upstream === "SUB-MRS-B" && d.downstream === "LS-MRS")).toBe(false);
    const r = rankRemedies(n, SCEN, 48, 12, 3);
    for (let i = 1; i < r.options.length; i++) expect(r.options[i - 1].perMillion).toBeGreaterThanOrEqual(r.options[i].perMillion);
    for (const o of r.options) { expect(o.annualReductionCi90[0]).toBeLessThanOrEqual(o.annualReduction); expect(o.annualReductionCi90[1]).toBeGreaterThanOrEqual(o.annualReduction); }
    expect(r.options.find((o) => o.id === "dji-second-feed")!.scenarioReduction).toBeGreaterThan(0);
    const m = model(n);
    expect(impact(n, m, [], 10, 1)).toEqual({ tbpsH: 0, unservedH: 0, dcH: 0 });
    expect(routingFor(n, new Set(["NX-01"]))).toBe(routingFor(n, new Set(["NX-01", "DC-FRA-1"])));
  }, 120_000);
});

describe("scale", () => {
  it("a million-edge synthetic dependency graph: propagation and shortest paths stay fast", () => {
    const N = 200_000, E = 1_000_000, u = mulberry32(5);
    const big: Network = { version: "big", seed: 5, nodes: [], demands: [], assets: [], dependencies: [] };
    for (let i = 0; i < N; i++) big.assets.push({ id: `A${i}`, type: "substation", name: "", owner: "", region: "europe", annualFailureRate: 0, repairHours: 1 });
    for (let k = 0; k < E; k++) { const a = Math.floor(u() * N), b = Math.floor(u() * N); if (a !== b) big.dependencies.push({ id: `E${k}`, upstream: `A${a}`, downstream: `A${b}`, type: "power", group: `g${k % 3}`, weight: 1 }); }
    let t = performance.now();
    const m = model(big);
    const reach = dependents(m, "A0");
    const tProp = performance.now() - t;
    t = performance.now();
    const adj: { to: number; w: number; arc: number }[][] = Array.from({ length: N }, () => []);
    big.dependencies.forEach((d, k) => { adj[+d.upstream.slice(1)].push({ to: +d.downstream.slice(1), w: 1 + (k % 7), arc: k }); });
    const sp = dijkstra(N, adj, 0);
    const tSp = performance.now() - t;
    expect(big.dependencies.length).toBeGreaterThan(999_000);
    expect(reach.length).toBeGreaterThan(N * 0.9); // average out-degree 5: almost everything is reachable
    expect(Number.isFinite(sp.dist[N - 1])).toBe(true);
    console.log(`million-edge graph: model + propagation ${tProp.toFixed(0)} ms, Dijkstra ${tSp.toFixed(0)} ms`);
    expect(tProp + tSp).toBeLessThan(20_000);
  }, 60_000);
});
