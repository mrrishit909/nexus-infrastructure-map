// A scenario: initiating failures -> the cascade over time -> traffic rerouted at every state, both capacity-aware and naive.
import { downSet, model, simulate, type Interval, type Model, type SimEvent } from "./cascade.ts";
import { HEADROOM, hotLinks, routeCapacityAware, routeShortestPath, type Routing } from "./flow.ts";
import type { Network } from "./network.ts";
import { degradedTbps } from "./resilience.ts";

export interface Stage {
  t: number;
  down: string[];
  backup: string[];
  routing: Routing;
  naive: Routing;
  hot: { id: string; util: number }[]; // capacity-aware links running into their reserve (above the 80% target)
  overloadedNaive: { id: string; util: number }[]; // naive links above 100%
  dcDown: number;
  portsDown: number;
}
export interface ScenarioResult { failures: Interval[]; seed: number; horizon: number; baseline: Routing; stages: Stage[]; events: SimEvent[]; unservedTbpsH: number; worst: Stage }

const routeCache = new WeakMap<Network, Map<string, { routing: Routing; naive: Routing }>>();
/** Routing depends only on which telecom assets are down, so it is cached per network by that set. */
export function routingFor(n: Network, down: Set<string>) {
  const c = routeCache.get(n) ?? new Map<string, { routing: Routing; naive: Routing }>();
  routeCache.set(n, c);
  const tel = [...down].filter((id) => id.startsWith("NX-") || id.startsWith("TL-") || id.startsWith("LS-") || id.startsWith("PV-LINK")).sort().join(",");
  let r = c.get(tel);
  if (!r) { r = { routing: routeCapacityAware(n, down), naive: routeShortestPath(n, down) }; c.set(tel, r); }
  return r;
}

export function runScenario(n: Network, failures: Interval[], horizon = 48, seed = 1, m: Model = model(n)): ScenarioResult {
  const { snapshots, events } = simulate(m, failures, horizon, seed);
  const baseline = routingFor(n, new Set()).routing;
  const stages: Stage[] = snapshots.map((s) => {
    const down = downSet(s);
    const { routing, naive } = routingFor(n, down);
    return {
      t: s.t, down: [...down].sort(), backup: [...s.state].filter(([, v]) => v === "backup").map(([k]) => k).sort(), routing, naive,
      hot: hotLinks(routing, HEADROOM + 0.01).map((l) => ({ id: l.id, util: l.util })), overloadedNaive: hotLinks(naive, 1.0001).map((l) => ({ id: l.id, util: l.util })),
      dcDown: [...down].filter((x) => x.startsWith("DC-") || x.startsWith("PV-DC")).length, portsDown: [...down].filter((x) => x.startsWith("PORT-")).length,
    };
  });
  // integrate unserved traffic over time (Tbps x hours)
  let tbpsH = 0;
  stages.forEach((st, i) => { const end = i + 1 < stages.length ? stages[i + 1].t : horizon; tbpsH += st.routing.unservedTbps * (end - st.t); });
  const worst = stages.reduce((a, b) => (b.routing.unservedTbps > a.routing.unservedTbps || (b.routing.unservedTbps === a.routing.unservedTbps && b.down.length > a.down.length) ? b : a));
  return { failures, seed, horizon, baseline, stages, events, unservedTbpsH: tbpsH, worst };
}

/** Per-demand latency change between two routings (ms), for the "traffic reroutes" view. */
export function latencyShift(base: Routing, now: Routing) {
  const b = new Map(base.demands.map((d) => [d.id, d]));
  return now.demands.map((d) => ({ id: d.id, label: d.label, before: b.get(d.id)!.latencyMs, after: d.latencyMs, unserved: d.unservedTbps }))
    .filter((x) => x.before !== x.after || x.unserved > 0);
}

/** Total degraded traffic of a scenario over its horizon (Tbps-hours), as the resilience module defines it. */
export function degradedTbpsH(r: ScenarioResult) {
  let x = 0;
  r.stages.forEach((s, i) => { x += degradedTbps(r.baseline, s.routing) * ((i + 1 < r.stages.length ? r.stages[i + 1].t : r.horizon) - s.t); });
  return x;
}

/**
 * Escalation search: of the substations that are a landing station's only grid feed, which one, failing at `at` hours on top of
 * the current failures, degrades the most traffic? One scenario run per candidate.
 */
export function worstNextFailure(n: Network, failures: Interval[], at = 1, seed = 1) {
  const single = [...new Set(n.assets.filter((a) => a.type === "landing_station").map((a) => n.dependencies.filter((d) => d.downstream === a.id && d.group === "grid"))
    .filter((ds) => ds.length === 1).map((ds) => ds[0].upstream))].filter((id) => !failures.some((f) => f.asset === id));
  const m = model(n);
  const ranked = single.map((id) => {
    const a = m.assets.get(id)!;
    return { id, degradedTbpsH: degradedTbpsH(runScenario(n, [...failures, { asset: id, start: at, end: at + a.repairHours }], 48, seed, m)) };
  }).sort((x, y) => y.degradedTbpsH - x.degradedTbpsH);
  return { best: ranked[0] ?? null, candidates: ranked.length, ranked };
}
