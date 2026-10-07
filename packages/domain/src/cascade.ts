// Dependency propagation over time. An asset needs every one of its dependency groups; a group is satisfied while the up members
// carry at least a quarter of its weight (so one of two feeds is enough, and a plant outage alone does not black out a substation
// that also has a grid tie). An asset that loses power runs on its generators for backupHours, then fails. Failures may form
// cycles (two substations feeding each other): the state at each instant is the fixed point of "up if not failed and every group
// satisfied", reached by repeatedly removing assets, which terminates because each pass only removes.
import type { Asset, Dependency, Network } from "./network.ts";
import { mulberry32 } from "./rng.ts";

export type State = "up" | "backup" | "down";
export interface Interval { asset: string; start: number; end: number } // hours
export interface Snapshot { t: number; state: Map<string, State>; cause: Map<string, string> }
export interface SimEvent { t: number; asset: string; kind: "failed" | "on_backup" | "backup_exhausted" | "restored" | "lost_supply"; cause: string | null }

export const GROUP_THRESHOLD = 0.25;
export const GENERATOR_START_FAILURE = 0.03;

export interface Model { assets: Map<string, Asset>; needs: Map<string, Map<string, Dependency[]>>; downstream: Map<string, string[]> }

export function model(n: Network): Model {
  const assets = new Map(n.assets.map((a) => [a.id, a]));
  const needs = new Map<string, Map<string, Dependency[]>>();
  const downstream = new Map<string, string[]>();
  for (const d of n.dependencies) {
    if (!assets.has(d.upstream) || !assets.has(d.downstream)) continue;
    const g = needs.get(d.downstream) ?? new Map<string, Dependency[]>();
    g.set(`${d.type}:${d.group}`, [...(g.get(`${d.type}:${d.group}`) ?? []), d]);
    needs.set(d.downstream, g);
    downstream.set(d.upstream, [...(downstream.get(d.upstream) ?? []), d.downstream]);
  }
  return { assets, needs, downstream };
}

/** Which groups of an asset are unsatisfied given the set of assets currently able to supply (up or on backup). */
function missing(m: Model, id: string, supplying: (x: string) => boolean): Dependency[] | null {
  const g = m.needs.get(id);
  if (!g) return null;
  for (const ds of g.values()) {
    const total = ds.reduce((s, d) => s + d.weight, 0), up = ds.filter((d) => supplying(d.upstream)).reduce((s, d) => s + d.weight, 0);
    if (up / total < GROUP_THRESHOLD - 1e-12) return ds;
  }
  return null;
}

/**
 * Event-driven timeline over [0, horizon] hours. `failures` are the initiating outages (start/end hours). Returns a snapshot at
 * every time the state changes, plus the event log. `seed` decides which generators fail to start (3% each), so a run is
 * reproducible from its inputs.
 */
export function simulate(m: Model, failures: Interval[], horizon: number, seed = 1): { snapshots: Snapshot[]; events: SimEvent[] } {
  const rnd = mulberry32(seed);
  const genFails = new Map<string, boolean>();
  const genFailsFor = (id: string) => { if (!genFails.has(id)) genFails.set(id, rnd() < GENERATOR_START_FAILURE); return genFails.get(id)!; };
  const lossStart = new Map<string, number>(); // when the asset's supply was lost (for backup timing)
  const times = new Set<number>([0]);
  for (const f of failures) { if (f.start <= horizon) times.add(Math.max(0, f.start)); if (f.end <= horizon) times.add(f.end); }
  const snapshots: Snapshot[] = [];
  const events: SimEvent[] = [];
  let prev = new Map<string, State>();
  const queue = [...times].sort((a, b) => a - b);
  const done = new Set<number>();
  while (queue.length) {
    const t = queue.shift()!;
    if (done.has(t) || t > horizon) continue;
    done.add(t);
    const failed = new Set(failures.filter((f) => f.start <= t && t < f.end).map((f) => f.asset));
    // fixed point: start from everything not directly failed, remove what lacks supply
    const state = new Map<string, State>();
    const cause = new Map<string, string>();
    for (const id of m.assets.keys()) state.set(id, failed.has(id) ? "down" : "up");
    for (let changed = true; changed; ) {
      changed = false;
      for (const [id, a] of m.assets) {
        if (state.get(id) === "down") continue;
        const lack = missing(m, id, (x) => state.get(x) !== "down");
        if (!lack) { if (state.get(id) === "backup") { state.set(id, "up"); changed = true; } continue; }
        const isPower = lack[0].type !== "telecom";
        if (!lossStart.has(id)) lossStart.set(id, t);
        const since = lossStart.get(id)!;
        const backupOk = isPower && (a.backupHours ?? 0) > 0 && !genFailsFor(id) && t - since < a.backupHours!;
        const next: State = backupOk ? "backup" : "down";
        if (state.get(id) !== next) {
          state.set(id, next);
          cause.set(id, lack.find((d) => state.get(d.upstream) === "down")?.upstream ?? lack[0].upstream);
          changed = true;
          if (next === "backup") { const exp = since + a.backupHours!; if (exp <= horizon && !done.has(exp)) { queue.push(exp); queue.sort((x, y) => x - y); } }
        }
      }
    }
    // supply restored: clear the loss timer
    for (const id of m.assets.keys()) if (lossStart.has(id) && !missing(m, id, (x) => state.get(x) !== "down")) lossStart.delete(id);
    for (const [id, s] of state) {
      const p = prev.get(id) ?? "up";
      if (s === p) continue;
      const c = cause.get(id) ?? null;
      if (s === "down") events.push({ t, asset: id, kind: failed.has(id) ? "failed" : p === "backup" ? "backup_exhausted" : "lost_supply", cause: failed.has(id) ? null : c });
      else if (s === "backup") events.push({ t, asset: id, kind: "on_backup", cause: c });
      else events.push({ t, asset: id, kind: "restored", cause: null });
    }
    snapshots.push({ t, state, cause });
    prev = state;
  }
  return { snapshots, events };
}

/** Assets that are not supplying anything at a snapshot (down). */
export const downSet = (s: Snapshot) => new Set([...s.state].filter(([, v]) => v === "down").map(([k]) => k));

/** Everything that depends, directly or indirectly, on an asset (for the inspector's "what this feeds"). Cycle-safe. */
export function dependents(m: Model, id: string): string[] {
  const seen = new Set<string>([id]), q = [id];
  for (let h = 0; h < q.length; h++) for (const d of m.downstream.get(q[h]) ?? []) if (!seen.has(d)) { seen.add(d); q.push(d); }
  seen.delete(id);
  return [...seen];
}
