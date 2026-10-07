// Resilience analysis: what a year of random failures costs (Monte Carlo), which assets matter most (criticality), where the
// network can be cut (min cut between regions), and which remediation buys the most per dollar.
//
// Service impact is one number, "degraded traffic" in Tbps-hours: traffic that cannot be carried counts in full, traffic that
// is carried but delayed counts in proportion to its extra latency, reaching full weight at 100 ms extra (a delay at which
// interactive services fail). Data-centre outage hours are reported beside it, not folded in.
import { model, simulate, downSet, type Interval, type Model } from "./cascade.ts";
import { maxFlow, type Arc } from "./graph.ts";
import { isLink, type Asset, type Dependency, type Network, type Region } from "./network.ts";
import { routingFor } from "./scenario.ts";
import type { Routing } from "./flow.ts";
import { mulberry32 } from "./rng.ts";

export const FULL_DEGRADATION_MS = 100;
const HOURS = 8760;

export function degradedTbps(base: Routing, now: Routing) {
  const b = new Map(base.demands.map((d) => [d.id, d]));
  let x = 0;
  for (const d of now.demands) {
    x += d.unservedTbps;
    const before = b.get(d.id)!.latencyMs;
    if (d.sentTbps > 0 && before !== null && d.latencyMs !== null) x += d.sentTbps * Math.min(1, Math.max(0, d.latencyMs - before) / FULL_DEGRADATION_MS);
  }
  return x;
}

/** Impact of a timeline of failures: degraded Tbps-hours and data-centre hours down. */
export function impact(n: Network, m: Model, failures: Interval[], horizon: number, seed: number) {
  const { snapshots } = simulate(m, failures, horizon, seed);
  const base = routingFor(n, new Set()).routing;
  let tbpsH = 0, dcH = 0, unservedH = 0;
  snapshots.forEach((s, i) => {
    const dt = (i + 1 < snapshots.length ? snapshots[i + 1].t : horizon) - s.t;
    if (dt <= 0) return;
    const down = downSet(s);
    if (down.size === 0) return;
    const r = routingFor(n, down).routing;
    tbpsH += degradedTbps(base, r) * dt;
    unservedH += r.unservedTbps * dt;
    dcH += [...down].filter((x) => x.startsWith("DC-") || x.startsWith("PV-DC")).length * dt;
  });
  return { tbpsH, unservedH, dcH };
}

// stable per-asset random stream: the same asset fails at the same times in every variant of the network (common random numbers)
function hash(s: string) { let h = 2166136261; for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return h >>> 0; }

export function sampleYear(assets: Asset[], year: number, seed: number): Interval[] {
  const out: Interval[] = [];
  for (const a of assets) {
    const u = mulberry32(hash(a.id) ^ Math.imul(year + 1, 0x9e3779b1) ^ seed);
    // Poisson count by inversion, then uniform start and lognormal repair (median = repairHours, sigma 0.6)
    let k = 0, p = Math.exp(-a.annualFailureRate), cum = p;
    const x = u();
    while (x > cum && k < 20) { k++; p *= a.annualFailureRate / k; cum += p; }
    for (let i = 0; i < k; i++) {
      const start = u() * HOURS;
      const z = Math.sqrt(-2 * Math.log(1 - u())) * Math.cos(2 * Math.PI * u());
      out.push({ asset: a.id, start, end: Math.min(HOURS, start + a.repairHours * Math.exp(0.6 * z)) });
    }
  }
  return out;
}

export interface MonteCarlo { years: number; meanTbpsH: number; ci90: [number, number]; p50: number; p95: number; p99: number; meanDcH: number; meanUnservedTbpsH: number; perYear: number[] }

export function monteCarlo(n: Network, years: number, seed = 11, onProgress?: (f: number) => void): MonteCarlo {
  const m = model(n);
  const per: number[] = [], dc: number[] = [], un: number[] = [];
  for (let y = 0; y < years; y++) {
    const r = impact(n, m, sampleYear(n.assets, y, seed), HOURS, seed + y);
    per.push(r.tbpsH); dc.push(r.dcH); un.push(r.unservedH);
    if (onProgress && y % 25 === 0) onProgress(y / years);
  }
  const mean = per.reduce((a, b) => a + b, 0) / years;
  const sd = Math.sqrt(per.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, years - 1));
  const s = [...per].sort((a, b) => a - b), q = (p: number) => s[Math.min(s.length - 1, Math.floor(p * s.length))];
  return { years, meanTbpsH: mean, ci90: [mean - (1.645 * sd) / Math.sqrt(years), mean + (1.645 * sd) / Math.sqrt(years)], p50: q(0.5), p95: q(0.95), p99: q(0.99),
    meanDcH: dc.reduce((a, b) => a + b, 0) / years, meanUnservedTbpsH: un.reduce((a, b) => a + b, 0) / years, perYear: per };
}

export interface Criticality { id: string; name: string; type: string; probability: number; impactTbpsH: number; dcH: number; redundancy: number; score: number }

/** Alternatives an asset has: for a link, how many link-disjoint routes join its ends without it; for a supplier, the fewest other supplies any dependent of it keeps. */
export function redundancy(n: Network, a: Asset): number {
  if (isLink(a)) {
    const idx = new Map(n.nodes.map((x, i) => [x, i]));
    const arcs: Arc[] = n.assets.filter((l) => isLink(l) && l.id !== a.id && idx.has(l.from!) && idx.has(l.to!)).flatMap((l) => [
      { from: idx.get(l.from!)!, to: idx.get(l.to!)!, cap: 1, cost: 0, id: l.id }, { from: idx.get(l.to!)!, to: idx.get(l.from!)!, cap: 1, cost: 0, id: l.id }]);
    return maxFlow(n.nodes.length, arcs, idx.get(a.from!)!, idx.get(a.to!)!).flow;
  }
  const mine = n.dependencies.filter((d) => d.upstream === a.id);
  if (!mine.length) return Infinity;
  return Math.min(...mine.map((d) => n.dependencies.filter((x) => x.downstream === d.downstream && x.group === d.group && x.type === d.type && x.upstream !== a.id).length));
}

/** Probability x impact for every asset failing alone for its median repair time; redundancy is shown, and is why impact is often zero. */
export function criticality(n: Network, seed = 3): Criticality[] {
  const m = model(n);
  return n.assets.map((a) => {
    const horizon = a.repairHours + (a.backupHours ?? 0) + 24;
    const r = impact(n, m, [{ asset: a.id, start: 0, end: a.repairHours }], horizon, seed);
    return { id: a.id, name: a.name, type: a.type, probability: a.annualFailureRate, impactTbpsH: r.tbpsH, dcH: r.dcH, redundancy: redundancy(n, a), score: a.annualFailureRate * r.tbpsH };
  }).sort((x, y) => y.score - x.score || y.dcH * y.probability - x.dcH * x.probability);
}

export const REGION_NAMES: Record<Region, string> = { north_america: "North America", south_america: "South America", europe: "Europe", africa: "Africa", middle_east: "Middle East", south_asia: "South Asia", east_asia: "East Asia", oceania: "Oceania" };

/** Minimum cut between two regions: the capacity that separates them and the links that make it up. */
export function cutSet(n: Network, a: Region, b: Region) {
  const idx = new Map(n.nodes.map((x, i) => [x, i]));
  const region = new Map(n.assets.filter((x) => x.type === "landing_station").map((x) => [x.id, x.region]));
  const N = n.nodes.length + 2, S = N - 2, T = N - 1;
  const links = n.assets.filter((l) => isLink(l) && idx.has(l.from!) && idx.has(l.to!));
  const arcs: Arc[] = links.flatMap((l) => [{ from: idx.get(l.from!)!, to: idx.get(l.to!)!, cap: l.capacityTbps!, cost: 0, id: l.id }, { from: idx.get(l.to!)!, to: idx.get(l.from!)!, cap: l.capacityTbps!, cost: 0, id: l.id }]);
  for (const [id, i] of idx) { if (region.get(id) === a) arcs.push({ from: S, to: i, cap: 1e9, cost: 0, id: "src" }); if (region.get(id) === b) arcs.push({ from: i, to: T, cap: 1e9, cost: 0, id: "snk" }); }
  const r = maxFlow(N, arcs, S, T);
  const cut = [...new Set(r.cut.filter((x) => x.id !== "src" && x.id !== "snk").map((x) => x.id))];
  const demand = n.demands.filter((d) => region.get(d.from) === a && region.get(d.to) === b).reduce((s, d) => s + d.tbps, 0);
  return { from: a, to: b, capacityTbps: r.flow, links: cut, demandTbps: demand };
}

export interface Remedy { id: string; title: string; costM: number; apply: (n: Network) => Network }

const clone = (n: Network): Network => ({ ...n, assets: n.assets.map((a) => ({ ...a })), dependencies: [...n.dependencies] });
const addDep = (n: Network, d: Omit<Dependency, "id">) => { n.dependencies.push({ ...d, id: `R-${n.dependencies.length + 1}` }); return n; };
const scaleCap = (n: Network, id: string, f: number) => { const a = n.assets.find((x) => x.id === id)!; a.capacityTbps = a.capacityTbps! * f; return n; };

export const REMEDIES: Remedy[] = [
  { id: "dji-second-feed", title: "Second grid feed for the Djibouti landing station (new substation B)", costM: 6, apply: (n0) => {
    const n = clone(n0); const s = n.assets.find((a) => a.id === "SUB-DJI-A")!;
    n.assets.push({ ...s, id: "SUB-DJI-B", name: "Djibouti substation B", at: { lat: s.at!.lat + 0.5, lon: s.at!.lon } });
    addDep(n, { upstream: "PLANT-DJI", downstream: "SUB-DJI-B", type: "power", group: "supply", weight: 0.7 });
    addDep(n, { upstream: "SUB-DJI-A", downstream: "SUB-DJI-B", type: "power", group: "supply", weight: 0.3 });
    return addDep(n, { upstream: "SUB-DJI-B", downstream: "LS-DJI", type: "power", group: "grid", weight: 1 }); } },
  { id: "bud-second-feed", title: "Second grid feed for the Bude landing station (new substation B)", costM: 5, apply: (n0) => {
    const n = clone(n0); const s = n.assets.find((a) => a.id === "SUB-BUD-A")!;
    n.assets.push({ ...s, id: "SUB-BUD-B", name: "Bude substation B", at: { lat: s.at!.lat + 0.5, lon: s.at!.lon } });
    addDep(n, { upstream: "PLANT-BUD", downstream: "SUB-BUD-B", type: "power", group: "supply", weight: 0.7 });
    addDep(n, { upstream: "SUB-BUD-A", downstream: "SUB-BUD-B", type: "power", group: "supply", weight: 0.3 });
    return addDep(n, { upstream: "SUB-BUD-B", downstream: "LS-BUD", type: "power", group: "grid", weight: 1 }); } },
  { id: "mrs-second-feed", title: "Connect the Marseille landing station to substation B", costM: 3, apply: (n0) => addDep(clone(n0), { upstream: "SUB-MRS-B", downstream: "LS-MRS", type: "power", group: "grid", weight: 1 }) },
  { id: "generators-72h", title: "72-hour generator fuel at every single-feed landing station", costM: 9, apply: (n0) => {
    const n = clone(n0);
    for (const a of n.assets) if (a.type === "landing_station" && n.dependencies.filter((d) => d.downstream === a.id && d.group === "grid").length < 2) a.backupHours = 72;
    return n; } },
  { id: "africa-upgrade", title: "Double the West Africa Coast and Benguela cables (NX-08, NX-09)", costM: 60, apply: (n0) => scaleCap(scaleCap(clone(n0), "NX-08", 2), "NX-09", 2) },
  { id: "jeddah-mumbai", title: "New 150 Tbps cable Jeddah–Mumbai, bypassing Djibouti", costM: 240, apply: (n0) => {
    const n = clone(n0); const j = n.assets.find((a) => a.id === "LS-JED")!, mu = n.assets.find((a) => a.id === "LS-MUM")!;
    const path = [j.at!, { lat: 14, lon: 52 }, { lat: 18, lon: 64 }, mu.at!];
    n.assets.push({ id: "NX-32", type: "submarine_cable", name: "NX-32 Jeddah–Mumbai (proposed)", owner: "proposed", region: "middle_east", path, from: "LS-JED", to: "LS-MUM", capacityTbps: 150, lengthKm: 4300, latencyMs: 24.2, annualFailureRate: 0.43, repairHours: 240 });
    addDep(n, { upstream: "LS-JED", downstream: "NX-32", type: "power", group: "end-a", weight: 1 });
    return addDep(n, { upstream: "LS-MUM", downstream: "NX-32", type: "power", group: "end-b", weight: 1 }); } },
  { id: "pacific-upgrade", title: "Add 50% to the Pacific Crossing and Kuroshio cables (NX-23, NX-21)", costM: 70, apply: (n0) => scaleCap(scaleCap(clone(n0), "NX-23", 1.5), "NX-21", 1.5) },
];

export interface RemedyResult { id: string; title: string; costM: number; scenarioTbpsH: number; scenarioReduction: number; annualTbpsH: number; annualReduction: number; annualReductionCi90: [number, number]; perMillion: number }

/** Evaluate every remedy on the current scenario and on the Monte Carlo year (same random failures for all variants). */
export function rankRemedies(n: Network, scenario: Interval[], horizon: number, years: number, seed = 11, onProgress?: (f: number) => void): { base: { scenarioTbpsH: number; annual: MonteCarlo }; options: RemedyResult[] } {
  const baseScenario = impact(n, model(n), scenario, horizon, 1).tbpsH;
  const baseMc = monteCarlo(n, years, seed);
  const options = REMEDIES.map((r, k) => {
    onProgress?.((k + 1) / (REMEDIES.length + 1));
    const v = r.apply(n);
    const sc = impact(v, model(v), scenario, horizon, 1).tbpsH;
    const mc = monteCarlo(v, years, seed);
    // paired by year: both variants saw the same failures, so the difference is far less noisy than either mean
    const diff = baseMc.perYear.map((x, y) => x - mc.perYear[y]);
    const annualReduction = diff.reduce((a, b) => a + b, 0) / years;
    const sd = Math.sqrt(diff.reduce((a, b) => a + (b - annualReduction) ** 2, 0) / Math.max(1, years - 1));
    const h = (1.645 * sd) / Math.sqrt(years);
    return { id: r.id, title: r.title, costM: r.costM, scenarioTbpsH: sc, scenarioReduction: baseScenario - sc, annualTbpsH: mc.meanTbpsH, annualReduction, annualReductionCi90: [annualReduction - h, annualReduction + h] as [number, number], perMillion: annualReduction / r.costM };
  }).sort((a, b) => b.perMillion - a.perMillion);
  return { base: { scenarioTbpsH: baseScenario, annual: baseMc }, options };
}
