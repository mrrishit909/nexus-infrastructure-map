/// <reference lib="webworker" />
// Simulation engine for the sandbox: cascade over time, capacity-aware and naive rerouting at every state, and the scenario part
// of the remediation ranking. Runs off the main thread so the globe keeps animating while it works.
import { worstNextFailure, runScenario, degradedTbps, impact, model, REMEDIES, type Network, type Stage } from "@nexus/domain";
import type { FromWorker, ScenarioLite, StageLite, ToWorker } from "./protocol.ts";

const post = (m: FromWorker) => (self as unknown as Worker).postMessage(m);
let net: Network | null = null;

function lite(s: Stage, base: Stage["routing"]): StageLite {
  return {
    t: s.t, down: s.down, backup: s.backup,
    links: Object.fromEntries(Object.values(s.routing.links).map((l) => [l.id, { util: l.util, loadAB: l.loadAB, loadBA: l.loadBA, cap: l.capacityTbps }])),
    naiveUtil: Object.fromEntries(Object.values(s.naive.links).map((l) => [l.id, l.util])),
    demands: s.routing.demands, unservedTbps: s.routing.unservedTbps, degradedTbps: degradedTbps(base, s.routing),
    hot: s.hot, overloadedNaive: s.overloadedNaive, dcDown: s.dcDown, portsDown: s.portsDown,
  };
}

/** A short digest of a result, so a replay after a crash can be checked against the original. */
function digest(x: unknown) {
  const s = JSON.stringify(x);
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0).toString(16).padStart(8, "0");
}

self.onmessage = (ev: MessageEvent<ToWorker>) => {
  const m = ev.data;
  try {
    if (m.type === "init") {
      const t0 = performance.now();
      net = m.network;
      const b = runScenario(net, [], 1); // also warms the routing cache
      post({ type: "ready", assets: net.assets.length, ms: performance.now() - t0, baseline: lite(b.stages[0], b.baseline) });
    } else if (m.type === "crash") {
      // failure lab: the engine dies mid-task, as a worker can (out of memory, a bug); the page must notice and recover
      throw new Error("simulated engine crash");
    } else if (m.type === "scenario") {
      const t0 = performance.now();
      const r = runScenario(net!, m.failures, m.horizon, m.seed);
      const stages = r.stages.map((s) => lite(s, r.baseline));
      let degraded = 0;
      stages.forEach((s, i) => { degraded += s.degradedTbps * ((i + 1 < stages.length ? stages[i + 1].t : m.horizon) - s.t); });
      const result: ScenarioLite = { failures: m.failures, seed: m.seed, horizon: m.horizon, stages, events: r.events, degradedTbpsH: degraded, unservedTbpsH: r.unservedTbpsH, hash: "", ms: 0 };
      result.hash = digest({ stages: result.stages.map((s) => [s.t, s.down, s.backup, s.unservedTbps]), events: result.events });
      result.ms = performance.now() - t0;
      post({ type: "scenario", id: m.id, result });
    } else if (m.type === "escalate") {
      const r = worstNextFailure(net!, m.failures, 1, m.seed);
      post({ type: "escalate", id: m.id, best: r.best, candidates: r.candidates });
    } else if (m.type === "remedies") {
      const t0 = performance.now();
      const base = impact(net!, model(net!), m.failures, m.horizon, 1).tbpsH;
      const options = REMEDIES.map((r, k) => {
        post({ type: "progress", id: m.id, stage: r.title, fraction: k / REMEDIES.length });
        const v = r.apply(net!);
        const sc = impact(v, model(v), m.failures, m.horizon, 1).tbpsH;
        return { id: r.id, title: r.title, costM: r.costM, scenarioTbpsH: sc, scenarioReduction: base - sc };
      });
      post({ type: "remedies", id: m.id, options, baseTbpsH: base, ms: performance.now() - t0 });
    }
  } catch (e) {
    if (m.type === "crash") { setTimeout(() => { throw e; }); return; } // an uncaught error, like a real crash
    post({ type: "error", id: "id" in m ? m.id : -1, message: e instanceof Error ? e.message : String(e) });
  }
};
