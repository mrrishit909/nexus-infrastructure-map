// Promise wrapper around the simulation worker, with crash detection: an uncaught error in the worker rejects every pending call
// and fires onCrash, so the store can restart the engine and replay.
import type { Network } from "@nexus/domain";
import type { FromWorker, StageLite, ToWorker } from "./protocol.ts";

type Req = ToWorker extends infer T ? (T extends { id: number } ? Omit<T, "id"> : never) : never;

export class SimClient {
  private w: Worker;
  private seq = 0;
  private waiting = new Map<number, { ok: (m: FromWorker) => void; err: (e: Error) => void; progress?: (stage: string, f: number) => void }>();
  ready: Promise<{ assets: number; ms: number; baseline: StageLite }>;
  dead = false;

  constructor(network: Network, onCrash: (e: Error) => void) {
    this.w = new Worker(new URL("./sim.worker.ts", import.meta.url), { type: "module" });
    let resolveReady!: (v: { assets: number; ms: number; baseline: StageLite }) => void;
    this.ready = new Promise((r) => (resolveReady = r));
    this.w.onmessage = (ev: MessageEvent<FromWorker>) => {
      const m = ev.data;
      if (m.type === "ready") return resolveReady(m);
      const h = this.waiting.get(m.id);
      if (!h) return;
      if (m.type === "progress") return h.progress?.(m.stage, m.fraction);
      this.waiting.delete(m.id);
      if (m.type === "error") h.err(new Error(m.message)); else h.ok(m);
    };
    this.w.onerror = (ev) => {
      ev.preventDefault();
      this.dead = true;
      const e = new Error(ev.message || "simulation engine crashed");
      for (const h of this.waiting.values()) h.err(e);
      this.waiting.clear();
      this.w.terminate();
      onCrash(e);
    };
    this.w.postMessage({ type: "init", network } satisfies ToWorker);
  }

  call<T extends FromWorker["type"]>(req: Req, progress?: (stage: string, f: number) => void): Promise<Extract<FromWorker, { type: T }>> {
    if (this.dead) return Promise.reject(new Error("simulation engine is not running"));
    const id = ++this.seq;
    return new Promise((ok, err) => {
      this.waiting.set(id, { ok: ok as (m: FromWorker) => void, err, progress });
      this.w.postMessage({ ...req, id });
    });
  }

  terminate() { this.dead = true; this.w.terminate(); }
}
