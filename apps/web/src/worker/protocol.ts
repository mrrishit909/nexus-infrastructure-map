// Messages between the page and the simulation worker.
import type { Network, SimEvent, RemedyResult, Interval } from "@nexus/domain";

/** One state of a scenario, trimmed for transfer: which assets are down / on backup, link loads, demand outcomes. */
export interface StageLite {
  t: number;
  down: string[];
  backup: string[];
  links: Record<string, { util: number; loadAB: number; loadBA: number; cap: number }>;
  naiveUtil: Record<string, number>;
  demands: { id: string; label: string; tbps: number; sentTbps: number; unservedTbps: number; latencyMs: number | null }[];
  unservedTbps: number;
  degradedTbps: number;
  hot: { id: string; util: number }[];
  overloadedNaive: { id: string; util: number }[];
  dcDown: number;
  portsDown: number;
}
export interface ScenarioLite { failures: Interval[]; seed: number; horizon: number; stages: StageLite[]; events: SimEvent[]; degradedTbpsH: number; unservedTbpsH: number; hash: string; ms: number }

export type ToWorker =
  | { type: "init"; network: Network }
  | { type: "scenario"; id: number; failures: Interval[]; seed: number; horizon: number }
  | { type: "remedies"; id: number; failures: Interval[]; horizon: number }
  | { type: "escalate"; id: number; failures: Interval[]; seed: number }
  | { type: "crash"; id: number };

export type FromWorker =
  | { type: "ready"; assets: number; ms: number; baseline: StageLite }
  | { type: "scenario"; id: number; result: ScenarioLite }
  | { type: "remedies"; id: number; options: Pick<RemedyResult, "id" | "title" | "costM" | "scenarioTbpsH" | "scenarioReduction">[]; baseTbpsH: number; ms: number }
  | { type: "escalate"; id: number; best: { id: string; degradedTbpsH: number } | null; candidates: number }
  | { type: "progress"; id: number; stage: string; fraction: number }
  | { type: "error"; id: number; message: string };
