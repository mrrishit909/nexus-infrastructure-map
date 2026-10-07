// Typed client for the NEXUS API (shapes match docs/openapi.json): bearer token, W3C traceparent per call, Idempotency-Key on
// every mutation, cursor pagination, ApiError on error bodies.
import type { Asset, Dependency, Interval, Network, SimEvent } from "@nexus/domain";

export class ApiError extends Error {
  status: number; code: string; traceId?: string;
  constructor(status: number, code: string, message: string, traceId?: string) { super(message); this.status = status; this.code = code; this.traceId = traceId; }
}
const hex = (n: number) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => b.toString(16).padStart(2, "0")).join("");

export interface ScenarioRecord { id: string; name: string; initialFailures: Interval[]; parameters: { seed: number; horizonHours: number }; status: string; createdAt: string }
export interface RunSummary { scenarioId: string; events: number; stages: number; degradedTbpsH: number; unservedTbpsH: number; worstHotLinks: { id: string; util: number }[] }

export class NexusClient {
  base: string; private token?: string;
  constructor(base: string, token?: string) { this.base = base.replace(/\/$/, ""); this.token = token; }
  private async req<T>(method: string, path: string, body?: unknown, idempotencyKey?: string): Promise<T> {
    const headers: Record<string, string> = { traceparent: `00-${hex(16)}-${hex(8)}-01` };
    if (this.token) headers.authorization = `Bearer ${this.token}`;
    if (body !== undefined) headers["content-type"] = "application/json";
    if (method !== "GET") headers["idempotency-key"] = idempotencyKey ?? crypto.randomUUID();
    const r = await fetch(this.base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const j = r.status === 204 ? null : await r.json().catch(() => null);
    if (!r.ok) throw new ApiError(r.status, j?.error?.code ?? "http_error", j?.error?.message ?? r.statusText, j?.error?.traceId);
    return j as T;
  }
  network() { return this.req<Network>("GET", "/v1/network"); }
  analysis() { return this.req<unknown>("GET", "/v1/analysis"); }
  assets(q: { type?: string; bbox?: [number, number, number, number]; limit?: number; cursor?: string } = {}) {
    const p = new URLSearchParams(Object.entries({ ...q, bbox: q.bbox?.join(",") }).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)]));
    return this.req<{ items: Asset[]; nextCursor: string | null }>("GET", `/v1/assets?${p}`);
  }
  dependencies(id: string) { return this.req<{ upstream: Dependency[]; downstream: Dependency[]; reach: string[] }>("GET", `/v1/assets/${id}/dependencies`); }
  createScenario(s: { name: string; initialFailures: Interval[]; parameters: { seed: number; horizonHours: number } }, key?: string) { return this.req<ScenarioRecord>("POST", "/v1/scenarios", s, key); }
  runScenario(id: string, key?: string) { return this.req<RunSummary>("POST", `/v1/scenarios/${id}/run`, {}, key); }
  events(id: string, cursor?: string) { return this.req<{ items: (SimEvent & { simTimeSeconds: number })[]; nextCursor: string | null }>("GET", `/v1/scenarios/${id}/events${cursor ? `?cursor=${cursor}` : ""}`); }
  pathCriticality(body: { from: string; to: string; failures?: string[] }) { return this.req<unknown>("POST", "/v1/path/criticality", body); }
  regionResilience(region: string) { return this.req<unknown>("GET", `/v1/regions/${region}/resilience`); }
}
