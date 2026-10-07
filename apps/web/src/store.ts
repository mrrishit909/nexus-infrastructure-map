// Application state, the source of truth. The scene and the motion layer read it; only these actions change it.
import { useSyncExternalStore } from "react";
import type { Asset, Interval, Network } from "@nexus/domain";
import { next, type JourneyEvent, type View } from "./journey.ts";
import { makeProvider, type Analysis, type DataProvider } from "./provider.ts";
import type { ScenarioLite, StageLite } from "./worker/protocol.ts";
import { SimClient } from "./worker/client.ts";

export interface Notice { id: string; text: string; kind: "info" | "ok" | "warn" }
export interface Layers { power: boolean; telecom: boolean; facilities: boolean; dependencies: boolean }

export interface AppState {
  view: View;
  network: Network | null;
  byId: Map<string, Asset>;
  analysis: Analysis | null;
  baseline: StageLite | null;
  load: { status: "idle" | "loading" | "ready" | "error"; message?: string; workerMs?: number };
  engine: { status: "ok" | "crashed" | "replaying"; lastHash?: string; replayMatched?: boolean; message?: string };
  privateLayer: boolean;
  layers: Layers;
  selected: string | null;
  scenario: { failures: Interval[]; seed: number; status: "idle" | "running" | "done" | "error"; result: ScenarioLite | null; error?: string; escalation?: { asset: string; why: string } };
  simHour: number;
  playing: boolean;
  speed: number; // simulated hours per real second
  report: { status: "idle" | "running" | "done" | "error"; stage?: string; fraction?: number; options?: { id: string; title: string; costM: number; scenarioTbpsH: number; scenarioReduction: number }[]; baseTbpsH?: number; ms?: number; error?: string };
  listView: boolean;
  reduced: boolean;
  motionPaused: boolean;
  hud: boolean;
  palette: boolean;
  help: boolean;
  webgl: "ok" | "lost" | "unsupported";
  notices: Notice[];
  announce: string;
}

const initial: AppState = {
  view: "intro0", network: null, byId: new Map(), analysis: null, baseline: null, load: { status: "idle" }, engine: { status: "ok" }, privateLayer: false,
  layers: { power: true, telecom: true, facilities: true, dependencies: true }, selected: null,
  scenario: { failures: [], seed: 1, status: "idle", result: null }, simHour: 0, playing: false, speed: 2,
  report: { status: "idle" }, listView: false, reduced: false, motionPaused: false, hud: false, palette: false, help: false, webgl: "ok", notices: [], announce: "",
};

let state: AppState = initial;
const subs = new Set<() => void>();
export const get = () => state;
export function set(patch: Partial<AppState> | ((s: AppState) => Partial<AppState>)) {
  state = { ...state, ...(typeof patch === "function" ? patch(state) : patch) };
  for (const s of subs) s();
}
export function useApp<T>(sel: (s: AppState) => T): T {
  return useSyncExternalStore((cb) => { subs.add(cb); return () => subs.delete(cb); }, () => sel(state), () => sel(initial));
}

export const provider: DataProvider = makeProvider();
export let engine: SimClient | null = null;
export const send = (e: JourneyEvent) => set((s) => ({ view: next(s.view, e) }));
export const say = (announce: string) => set({ announce });
export const nameOf = (id: string) => state.byId.get(id)?.name ?? id;
const notice = (text: string, kind: Notice["kind"] = "info") => set((s) => ({ notices: [{ id: `${Date.now()}-${Math.random()}`, text, kind }, ...s.notices].slice(0, 4) }));

/** The scenario stage in force at the scrubbed hour. */
export function stageAt(r: ScenarioLite | null, hour: number): StageLite | null {
  if (!r) return null;
  let s = r.stages[0];
  for (const x of r.stages) if (x.t <= hour + 1e-9) s = x;
  return s;
}

function startEngine(n: Network) {
  engine?.terminate();
  engine = new SimClient(n, (e) => onCrash(e));
  return engine.ready;
}

export async function load(privateLayer = state.privateLayer) {
  set({ load: { status: "loading" } });
  try {
    const [network, analysis] = await Promise.all([provider.loadNetwork(privateLayer), state.analysis ? Promise.resolve(state.analysis) : provider.loadAnalysis()]);
    const r = await startEngine(network);
    set({ network, analysis, baseline: r.baseline, byId: new Map(network.assets.map((a) => [a.id, a])), privateLayer, load: { status: "ready", workerMs: Math.round(r.ms) } });
  } catch (e) {
    set({ load: { status: "error", message: (e as Error).message } });
  }
}

export async function setPrivate(on: boolean) {
  await load(on);
  say(on ? "Showing Meridian Telecom's private layer: one private route and one edge site, visible to that tenant only." : "Private layer hidden.");
  if (state.scenario.result) await runScenario();
}

export function select(id: string | null) {
  if (id === null) { set({ selected: null }); if (state.view === "focus") send({ type: "CLEAR" }); return; }
  const a = state.byId.get(id);
  if (!a) return;
  set({ selected: id });
  send({ type: "SELECT" });
  say(`Selected ${a.name}${a.capacityTbps ? `, ${a.capacityTbps} terabits per second` : ""}.`);
}

/** Add a failure of the selected (or given) asset at hour `start`, lasting its median repair time. */
export function addFailure(id: string, start = 0) {
  const a = state.byId.get(id);
  if (!a || state.scenario.failures.some((f) => f.asset === id)) return;
  const f: Interval = { asset: id, start, end: start + a.repairHours };
  set((s) => ({ scenario: { ...s.scenario, failures: [...s.scenario.failures, f], escalation: undefined } }));
}
export function removeFailure(id: string) { set((s) => ({ scenario: { ...s.scenario, failures: s.scenario.failures.filter((f) => f.asset !== id) } })); }
export function setSeed(seed: number) { set((s) => ({ scenario: { ...s.scenario, seed } })); }

export async function runScenario(opts: { autoplay?: boolean; keepHour?: boolean } = {}) {
  const sc = state.scenario;
  if (!engine || !sc.failures.length) return;
  set((s) => ({ scenario: { ...s.scenario, status: "running", error: undefined }, report: { status: "idle" } }));
  try {
    const m = await engine.call<"scenario">({ type: "scenario", failures: sc.failures, seed: sc.seed, horizon: 48 });
    const r = m.result;
    set((s) => ({ scenario: { ...s.scenario, status: "done", result: r }, engine: { ...s.engine, lastHash: r.hash }, simHour: opts.keepHour ? s.simHour : 0, playing: opts.autoplay !== false && !s.reduced && !s.motionPaused }));
    send({ type: "RUN" });
    const worst = r.stages.reduce((a, b) => (b.degradedTbps > a.degradedTbps ? b : a));
    say(`Scenario ran: ${r.stages.length} states over 48 hours, ${r.events.length} events. Worst state at hour ${worst.t}: ${worst.down.length} assets down, ${worst.hot.length} links running into their reserve, ${Math.round(worst.unservedTbps)} terabits per second unserved.`);
    provider.saveScenario(sc.failures.map((f) => nameOf(f.asset)).join(" + "), sc.failures, sc.seed).catch(() => {});
  } catch (e) {
    if (state.engine.status !== "ok") return; // a crash is handled by onCrash
    set((s) => ({ scenario: { ...s.scenario, status: "error", error: (e as Error).message } }));
  }
}

/**
 * Escalation: the single-feed substation whose loss, on top of the current scenario, degrades the most traffic. Each candidate is
 * one more scenario run in the worker; the winner is added at hour 1.
 */
export async function escalate() {
  const n = state.network, sc = state.scenario;
  if (!n || !engine || !sc.failures.length) return;
  set((s) => ({ scenario: { ...s.scenario, status: "running" } }));
  const m = await engine.call<"escalate">({ type: "escalate", failures: sc.failures, seed: sc.seed });
  const best = m.best ? { sub: m.best.id } : null;
  const single = { size: m.candidates };
  if (!best) return;
  const why = `${nameOf(best.sub)}: the only grid feed of its landing station; of ${single.size} single-feed substations, losing this one on top of the current scenario degrades the most traffic`;
  addFailure(best.sub, 1);
  set((s) => ({ scenario: { ...s.scenario, escalation: { asset: best!.sub, why } } }));
  await runScenario({ keepHour: true });
  notice(`Escalated: ${why}.`, "warn");
}

export async function buildReport() {
  const sc = state.scenario;
  if (!engine || !sc.failures.length) return;
  send({ type: "REPORT" });
  set({ report: { status: "running", stage: "Starting", fraction: 0 } });
  try {
    const m = await engine.call<"remedies">({ type: "remedies", failures: sc.failures, horizon: 48 }, (stage, fraction) => set((s) => ({ report: { ...s.report, stage, fraction } })));
    set({ report: { status: "done", options: m.options, baseTbpsH: m.baseTbpsH, ms: Math.round(m.ms) } });
    say("Resilience report ready.");
  } catch (e) {
    if (state.engine.status === "ok") set({ report: { status: "error", error: (e as Error).message } });
  }
}

/** Failure lab: kill the engine mid-run. */
export function crashEngine() {
  if (!engine) return;
  engine.call({ type: "crash" }).catch(() => {});
}

async function onCrash(e: Error) {
  set((s) => ({ engine: { ...s.engine, status: "crashed", message: e.message }, playing: false }));
  notice("The simulation engine crashed. Restarting it and replaying the scenario from its inputs…", "warn");
  say("Simulation engine crashed. Restarting and replaying.");
  const before = state.engine.lastHash;
  await new Promise((r) => setTimeout(r, 600));
  set((s) => ({ engine: { ...s.engine, status: "replaying" } }));
  await startEngine(state.network!);
  set((s) => ({ engine: { ...s.engine, status: "ok" } }));
  if (state.scenario.failures.length) {
    await runScenario({ autoplay: false, keepHour: true });
    const matched = !!before && before === state.engine.lastHash;
    set((s) => ({ engine: { ...s.engine, replayMatched: matched } }));
    notice(matched ? `Engine restarted. Replay identical to the run before the crash (digest ${before}).` : "Engine restarted; scenario re-run.", "ok");
  } else notice("Engine restarted.", "ok");
}
