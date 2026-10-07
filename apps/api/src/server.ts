// NEXUS API: one Fastify process standing in for the blueprint's asset-registry, dependency-graph, geospatial, simulation,
// routing, scenario, risk, event-stream, reporting and identity services (README "Not built" says why it is one process).
import Fastify, { type FastifyReply, type FastifyRequest } from "fastify";
import swagger from "@fastify/swagger";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import pg from "pg";
import {
  cutSet, criticality, degradedTbpsH, dependents, isLink, maxFlow, model, routeCapacityAware, runScenario, REGION_NAMES,
  type Arc, type Asset, type Dependency, type Interval, type Network, type Region,
} from "../../../packages/domain/src/index.ts";
import { audit, canonical, pool, sha256, withTenant } from "./db.ts";
import nodemailer from "nodemailer";

interface Auth { org: string; slug: string; role: "viewer" | "operator" | "admin"; label: string }
declare module "fastify" { interface FastifyRequest { auth?: Auth; traceId: string; t0: bigint } }
class ApiError extends Error {
  status: number; code: string; details?: unknown;
  constructor(status: number, code: string, message: string, details?: unknown) { super(message); this.status = status; this.code = code; this.details = details; }
}

const Err = { type: "object", required: ["error"], properties: { error: { type: "object", required: ["code", "message"], properties: { code: { type: "string" }, message: { type: "string" }, traceId: { type: "string" }, details: {} } } } };
const Obj = { type: "object", additionalProperties: true };
const AssetS = { type: "object", additionalProperties: true, required: ["id", "type", "name"], properties: { id: { type: "string" }, type: { type: "string" }, name: { type: "string" }, capacityTbps: { type: "number" }, tenant: { type: "string" } } };
const DepS = { type: "object", additionalProperties: true, required: ["id", "upstream", "downstream", "type"], properties: { id: { type: "string" }, upstream: { type: "string" }, downstream: { type: "string" }, type: { type: "string" }, weight: { type: "number" }, group: { type: "string" } } };
const Page = (item: object) => ({ type: "object", required: ["items"], properties: { items: { type: "array", items: item }, nextCursor: { type: ["string", "null"] } } });
const idemHeader = { type: "object", properties: { "idempotency-key": { type: "string", minLength: 8, maxLength: 128 } }, required: ["idempotency-key"] };
const sec = [{ bearer: [] }];
const ScenarioS = { type: "object", additionalProperties: true, required: ["id", "name", "initialFailures", "parameters", "status"], properties: { id: { type: "string" }, name: { type: "string" }, initialFailures: { type: "array", items: Obj }, parameters: Obj, status: { type: "string" }, createdAt: { type: "string" } } };
const RunS = { type: "object", additionalProperties: true, required: ["scenarioId", "events", "stages", "degradedTbpsH"], properties: { scenarioId: { type: "string" }, events: { type: "integer" }, stages: { type: "integer" }, degradedTbpsH: { type: "number" }, unservedTbpsH: { type: "number" }, worstHotLinks: { type: "array", items: Obj } } };

function limiter(capacity: number, perSec: number) {
  const b = new Map<string, { tokens: number; at: number }>();
  return (key: string) => {
    const now = Date.now(), s = b.get(key) ?? { tokens: capacity, at: now };
    s.tokens = Math.min(capacity, s.tokens + ((now - s.at) / 1000) * perSec); s.at = now;
    const ok = s.tokens >= 1;
    if (ok) s.tokens -= 1;
    b.set(key, s);
    return { ok, remaining: Math.floor(s.tokens), resetS: Math.ceil((capacity - s.tokens) / perSec) };
  };
}

/** The network a tenant can see: the shared layer plus its own private layer, filtered by row-level security in the query. */
async function loadNetwork(c: pg.PoolClient): Promise<Network> {
  const as = (await c.query("SELECT * FROM infrastructure_assets WHERE deleted_at IS NULL ORDER BY id")).rows;
  const ds = (await c.query("SELECT * FROM dependencies ORDER BY id")).rows;
  const dm = (await c.query("SELECT * FROM demands ORDER BY id")).rows;
  const assets: Asset[] = as.map((r) => {
    const m = r.metadata ?? {}, g = r.geom;
    const a: Asset = { id: r.id, type: r.asset_type, name: r.name, owner: r.owner_org, region: m.region, metro: m.metro, from: m.from, to: m.to, lengthKm: m.lengthKm, latencyMs: m.latencyMs,
      annualFailureRate: m.annualFailureRate, repairHours: m.repairHours, backupHours: m.backupHours, capacityTbps: r.capacity === null ? undefined : Number(r.capacity) };
    if (g?.type === "Point") a.at = { lat: g.coordinates[1], lon: g.coordinates[0] };
    if (g?.type === "LineString") a.path = g.coordinates.map((p: number[]) => ({ lat: p[1], lon: p[0] }));
    if (r.tenant_id) a.tenant = r.tenant_id;
    for (const k of Object.keys(a) as (keyof Asset)[]) if (a[k] === undefined || a[k] === null) delete a[k];
    return a;
  });
  const dependencies: Dependency[] = ds.map((r) => ({ id: r.id, upstream: r.upstream_asset_id, downstream: r.downstream_asset_id, type: r.dependency_type, weight: r.weight, group: r.redundancy_group }));
  return { version: "db", seed: 0, assets, dependencies, demands: dm.map((r) => ({ id: r.id, from: r.from_asset, to: r.to_asset, tbps: r.tbps, label: r.label })), nodes: assets.filter((a) => a.type === "landing_station").map((a) => a.id) };
}

export async function build(opts: { rateLimit?: number; logger?: boolean; mail?: { host: string; port: number } | null } = {}) {
  const app = Fastify({ logger: opts.logger ?? true, genReqId: () => randomBytes(8).toString("hex"), bodyLimit: 256 * 1024 });
  const limit = limiter(opts.rateLimit ?? 120, (opts.rateLimit ?? 120) / 60);
  const metrics = new Map<string, { n: number; errors: number; lat: number[] }>();
  const mailer = opts.mail === null ? null : nodemailer.createTransport({ host: opts.mail?.host ?? process.env.MAIL_HOST ?? "127.0.0.1", port: opts.mail?.port ?? Number(process.env.MAIL_PORT ?? 1025), secure: false });
  const nets = new Map<string, Network>();
  const crits = new WeakMap<Network, ReturnType<typeof criticality>>(); // criticality runs 217 single-failure scenarios: once per network // per tenant ("" = public), rebuilt when the seed changes
  let analysis: unknown = null;
  try { analysis = JSON.parse(readFileSync(new URL("../../../data/fixtures/analysis.json", import.meta.url), "utf8")); } catch { /* generated later */ }

  await app.register(swagger, {
    openapi: { openapi: "3.1.0", info: { title: "NEXUS API", version: "1.0.0", description: "Infrastructure dependency and resilience API on a synthetic network. Mutations need an Idempotency-Key header. Errors are {error:{code,message,traceId}}. Lists are paginated with ?limit and ?cursor (nextCursor). Private asset layers are visible only to the tenant that owns them." },
      components: { securitySchemes: { bearer: { type: "http", scheme: "bearer" } } }, servers: [{ url: "http://localhost:8490" }] },
  });

  app.addHook("onRequest", async (req, reply) => {
    req.t0 = process.hrtime.bigint();
    const m = /^00-([0-9a-f]{32})-([0-9a-f]{16})-0[01]$/.exec(String(req.headers.traceparent ?? ""));
    req.traceId = m ? m[1] : randomBytes(16).toString("hex");
    reply.header("traceparent", `00-${req.traceId}-${randomBytes(8).toString("hex")}-01`);
    reply.header("x-content-type-options", "nosniff").header("referrer-policy", "no-referrer").header("cache-control", "no-store");
    const origin = String(req.headers.origin ?? "");
    const allowed = (process.env.CORS_ORIGINS ?? "http://localhost:8491,http://127.0.0.1:8491,http://localhost:3000").split(",");
    if (allowed.includes(origin)) reply.header("access-control-allow-origin", origin).header("vary", "origin").header("access-control-allow-headers", "authorization,content-type,idempotency-key,traceparent").header("access-control-allow-methods", "GET,POST,OPTIONS").header("access-control-expose-headers", "traceparent,ratelimit-limit,ratelimit-remaining,ratelimit-reset");
    if (req.method === "OPTIONS") return reply.code(204).send();
    const h = String(req.headers.authorization ?? "");
    if (h.startsWith("Bearer ")) {
      const r = await pool.query("SELECT t.role, t.label, o.id, o.slug FROM api_tokens t JOIN organizations o ON o.id = t.organization_id WHERE t.token_sha256 = $1", [sha256(h.slice(7))]);
      if (!r.rows[0]) throw new ApiError(401, "unauthenticated", "unknown token");
      req.auth = { org: r.rows[0].id, slug: r.rows[0].slug, role: r.rows[0].role, label: r.rows[0].label };
    }
    const rl = limit(req.auth?.label ?? req.ip);
    reply.header("ratelimit-limit", opts.rateLimit ?? 120).header("ratelimit-remaining", rl.remaining).header("ratelimit-reset", rl.resetS);
    if (!rl.ok) { reply.header("retry-after", rl.resetS); throw new ApiError(429, "rate_limited", "too many requests"); }
  });
  app.addHook("onResponse", async (req, reply) => {
    const route = `${req.method} ${req.routeOptions.url ?? "unmatched"}`;
    const m = metrics.get(route) ?? { n: 0, errors: 0, lat: [] };
    m.n++; if (reply.statusCode >= 500) m.errors++;
    m.lat.push(Number(process.hrtime.bigint() - req.t0) / 1e6); if (m.lat.length > 2000) m.lat.shift();
    metrics.set(route, m);
    req.log.info({ traceId: req.traceId, route, status: reply.statusCode, tenant: req.auth?.slug }, "request");
  });
  app.setErrorHandler((e: Error & { statusCode?: number; validation?: unknown }, req, reply) => {
    if (e instanceof ApiError) return reply.code(e.status).send({ error: { code: e.code, message: e.message, traceId: req.traceId, details: e.details } });
    if (e.validation) return reply.code(400).send({ error: { code: "invalid_request", message: e.message, traceId: req.traceId } });
    req.log.error({ err: e, traceId: req.traceId }, "unhandled");
    return reply.code(e.statusCode && e.statusCode < 500 ? e.statusCode : 500).send({ error: { code: "internal", message: e.statusCode && e.statusCode < 500 ? e.message : "internal error", traceId: req.traceId } });
  });

  const need = (req: FastifyRequest, role?: "operator"): Auth => {
    if (!req.auth) throw new ApiError(401, "unauthenticated", "Bearer token required");
    if (role && req.auth.role === "viewer") throw new ApiError(403, "forbidden", "viewer tokens cannot run or change scenarios");
    return req.auth;
  };
  /** The tenant's view of the network (anonymous callers get the shared layer only). */
  const network = async (req: FastifyRequest) => {
    const key = req.auth?.org ?? "";
    const hit = nets.get(key);
    if (hit) return hit;
    const n = await withTenant(key, loadNetwork);
    nets.set(key, n);
    return n;
  };
  async function idempotent(req: FastifyRequest, reply: FastifyReply, run: () => Promise<{ status: number; body: unknown }>) {
    const a = need(req, "operator");
    const key = String(req.headers["idempotency-key"]);
    const hash = sha256(JSON.stringify(req.body ?? null) + req.url);
    const prior = await withTenant(a.org, (c) => c.query("SELECT request_sha256, status, response FROM idempotency_keys WHERE key = $1", [key]));
    if (prior.rows[0]) {
      if (prior.rows[0].request_sha256 !== hash) throw new ApiError(409, "idempotency_conflict", "this Idempotency-Key was used with a different request");
      return reply.code(prior.rows[0].status).header("idempotent-replayed", "true").send(prior.rows[0].response);
    }
    const out = await run();
    await withTenant(a.org, (c) => c.query("INSERT INTO idempotency_keys (tenant_id, key, method, path, request_sha256, status, response) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING", [a.org, key, req.method, req.url, hash, out.status, out.body]));
    return reply.code(out.status).send(out.body);
  }
  const asset = (n: Network, id: string) => { const a = n.assets.find((x) => x.id === id); if (!a) throw new ApiError(404, "not_found", `no asset ${id}`); return a; };

  app.get("/healthz", { schema: { hide: true } }, async () => { await pool.query("SELECT 1"); return { ok: true }; });
  app.get("/openapi.json", { schema: { hide: true } }, async () => app.swagger());
  app.get("/metrics", { schema: { hide: true } }, async (_, reply) => {
    const q = (a: number[], p: number) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : 0; };
    const lines = ["# TYPE nexus_requests_total counter", "# TYPE nexus_request_errors_total counter", "# TYPE nexus_request_latency_ms summary"];
    for (const [r, m] of metrics) {
      const l = `route="${r}"`;
      lines.push(`nexus_requests_total{${l}} ${m.n}`, `nexus_request_errors_total{${l}} ${m.errors}`);
      for (const p of [0.5, 0.95, 0.99]) lines.push(`nexus_request_latency_ms{${l},quantile="${p}"} ${q(m.lat, p).toFixed(2)}`);
    }
    lines.push(`nexus_db_pool_total ${pool.totalCount}`, `nexus_db_pool_idle ${pool.idleCount}`, `nexus_db_pool_waiting ${pool.waitingCount}`);
    return reply.type("text/plain; version=0.0.4").send(lines.join("\n") + "\n");
  });

  app.get("/v1/network", { schema: { tags: ["assets"], summary: "Every asset, dependency and demand the caller may see (shared layer, plus the private layer of the caller's tenant)", response: { 200: { type: "object", additionalProperties: true, required: ["assets", "dependencies", "demands"], properties: { assets: { type: "array", items: AssetS }, dependencies: { type: "array", items: DepS }, demands: { type: "array", items: Obj } } } } } }, async (req) => network(req));
  app.get("/v1/analysis", { schema: { tags: ["risk"], summary: "Precomputed resilience analysis of the shared network (Monte Carlo, criticality, cut-sets, remediation)", response: { 200: Obj, 503: Err } } }, async () => { if (!analysis) throw new ApiError(503, "not_ready", "run data/simulators/generate.ts"); return analysis; });

  app.get("/v1/assets", {
    schema: { tags: ["assets"], summary: "List assets; bbox = minLon,minLat,maxLon,maxLat matches points inside it and lines that cross it", querystring: { type: "object", properties: { type: { type: "string" }, bbox: { type: "string", pattern: "^-?[\\d.]+,-?[\\d.]+,-?[\\d.]+,-?[\\d.]+$" }, limit: { type: "integer", minimum: 1, maximum: 500, default: 100 }, cursor: { type: "string" } } }, response: { 200: Page(AssetS), 400: Err } },
  }, async (req) => {
    const q = req.query as { type?: string; bbox?: string; limit: number; cursor?: string };
    const n = await network(req);
    const box = q.bbox?.split(",").map(Number);
    const inBox = (p: { lat: number; lon: number }) => !box || (p.lon >= box[0] && p.lat >= box[1] && p.lon <= box[2] && p.lat <= box[3]);
    const after = q.cursor ? Buffer.from(q.cursor, "base64url").toString() : "";
    const rows = n.assets.filter((a) => a.id > after && (!q.type || a.type === q.type) && (a.at ? inBox(a.at) : (a.path ?? []).some(inBox))).sort((x, y) => x.id.localeCompare(y.id));
    const items = rows.slice(0, q.limit);
    return { items, nextCursor: rows.length > q.limit ? Buffer.from(items.at(-1)!.id).toString("base64url") : null };
  });

  app.get("/v1/assets/:id/dependencies", { schema: { tags: ["assets"], params: { type: "object", properties: { id: { type: "string" } } }, response: { 200: { type: "object", required: ["upstream", "downstream", "reach"], properties: { upstream: { type: "array", items: DepS }, downstream: { type: "array", items: DepS }, reach: { type: "array", items: { type: "string" } } } }, 404: Err } } }, async (req) => {
    const n = await network(req), id = (req.params as { id: string }).id;
    asset(n, id);
    return { upstream: n.dependencies.filter((d) => d.downstream === id), downstream: n.dependencies.filter((d) => d.upstream === id), reach: dependents(model(n), id) };
  });

  const FailureS = { type: "object", required: ["asset", "start"], properties: { asset: { type: "string", pattern: "^[A-Z0-9-]{3,24}$" }, start: { type: "number", minimum: 0, maximum: 48 }, end: { type: "number", minimum: 0, maximum: 10000 } } };
  app.post("/v1/scenarios", { schema: { tags: ["scenarios"], security: sec, headers: idemHeader, body: { type: "object", required: ["name", "initialFailures"], properties: { name: { type: "string", minLength: 1, maxLength: 120 }, initialFailures: { type: "array", items: FailureS, minItems: 1, maxItems: 20 }, parameters: { type: "object", properties: { seed: { type: "integer", minimum: 1 }, horizonHours: { type: "number", minimum: 1, maximum: 168 } } } } }, response: { 201: ScenarioS, 400: Err, 401: Err, 403: Err, 404: Err, 409: Err } } }, async (req, reply) =>
    idempotent(req, reply, async () => {
      const a = need(req, "operator");
      const b = req.body as { name: string; initialFailures: Interval[]; parameters?: { seed?: number; horizonHours?: number } };
      const n = await network(req);
      // every failure must name an asset this tenant can see: another tenant's private asset is a 404, exactly like a missing one
      const failures = b.initialFailures.map((f) => { const x = asset(n, f.asset); return { asset: f.asset, start: f.start, end: f.end ?? f.start + x.repairHours }; });
      const id = randomUUID(), parameters = { seed: b.parameters?.seed ?? 1, horizonHours: b.parameters?.horizonHours ?? 48 };
      const row = await withTenant(a.org, async (c) => {
        const r = await c.query("INSERT INTO scenarios (id, tenant_id, name, created_by, initial_failures, parameters) VALUES ($1,$2,$3,$4,$5,$6) RETURNING created_at", [id, a.org, b.name, a.label, JSON.stringify(failures), parameters]);
        await audit(c, a.org, a.label, "scenario.create", id, { failures: failures.map((f) => f.asset) }, req.traceId);
        return r.rows[0];
      });
      return { status: 201, body: { id, name: b.name, initialFailures: failures, parameters, status: "created", createdAt: new Date(row.created_at).toISOString() } };
    }));

  app.post("/v1/scenarios/:id/run", { schema: { tags: ["scenarios"], security: sec, headers: idemHeader, params: { type: "object", properties: { id: { type: "string", format: "uuid" } } }, response: { 200: RunS, 400: Err, 401: Err, 403: Err, 404: Err, 409: Err } } }, async (req, reply) =>
    idempotent(req, reply, async () => {
      const a = need(req, "operator");
      const id = (req.params as { id: string }).id;
      const sc = (await withTenant(a.org, (c) => c.query("SELECT * FROM scenarios WHERE id = $1", [id]))).rows[0];
      if (!sc) throw new ApiError(404, "not_found", `no scenario ${id}`);
      const n = await network(req);
      const r = runScenario(n, sc.initial_failures, sc.parameters.horizonHours, sc.parameters.seed);
      const worst = r.stages.reduce((x, y) => (y.hot.length > x.hot.length ? y : x));
      const summary = { scenarioId: id, events: r.events.length, stages: r.stages.length, degradedTbpsH: degradedTbpsH(r), unservedTbpsH: r.unservedTbpsH, worstHotLinks: worst.hot.slice(0, 10) };
      await withTenant(a.org, async (c) => {
        await c.query("DELETE FROM simulation_events WHERE scenario_id = $1", [id]); // a re-run replaces the previous run (same inputs, same events)
        let seq = 0;
        for (const e of r.events)
          await c.query("INSERT INTO simulation_events (tenant_id, scenario_id, seq, sim_time_seconds, asset_id, event_type, severity, cause_asset_id, details) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
            [a.org, id, seq++, e.t * 3600, e.asset, e.kind, e.kind === "restored" ? 0 : e.kind === "on_backup" ? 0.5 : 1, e.cause, null]);
        await c.query("UPDATE scenarios SET status = 'ran', summary = $2, updated_at = now() WHERE id = $1", [id, summary]);
        await audit(c, a.org, a.label, "scenario.run", id, { events: r.events.length, degradedTbpsH: Math.round(summary.degradedTbpsH) }, req.traceId);
      });
      // notification sink: the tenant's resilience desk gets the run summary (Mailpit in Docker); a failed send never fails the run
      mailer?.sendMail({ from: "nexus@nexus.local", to: `resilience@${a.slug}.example`, subject: `Scenario "${sc.name}" ran: ${Math.round(summary.degradedTbpsH)} Tbps-h degraded`,
        text: `Synthetic network. ${summary.events} events over ${sc.parameters.horizonHours} h, ${Math.round(summary.unservedTbpsH)} Tbps-h unserved. Worst links: ${summary.worstHotLinks.map((h) => `${h.id} ${Math.round(h.util * 100)}%`).join(", ")}.` })
        .catch((e) => req.log.warn({ err: e, traceId: req.traceId }, "mail sink unreachable"));
      return { status: 200, body: summary };
    }));

  app.get("/v1/scenarios/:id/events", { schema: { tags: ["scenarios"], security: sec, params: { type: "object", properties: { id: { type: "string", format: "uuid" } } }, querystring: { type: "object", properties: { limit: { type: "integer", minimum: 1, maximum: 500, default: 200 }, cursor: { type: "string" } } }, response: { 200: Page({ type: "object", additionalProperties: true, required: ["seq", "t", "asset", "kind"], properties: { seq: { type: "integer" }, t: { type: "number" }, simTimeSeconds: { type: "number" }, asset: { type: "string" }, kind: { type: "string" }, cause: { type: ["string", "null"] } } }), 400: Err, 401: Err, 404: Err } } }, async (req) => {
    const a = need(req);
    const id = (req.params as { id: string }).id, q = req.query as { limit: number; cursor?: string };
    const after = q.cursor ? Number(Buffer.from(q.cursor, "base64url").toString()) : -1;
    const rows = await withTenant(a.org, async (c) => {
      if (!(await c.query("SELECT 1 FROM scenarios WHERE id = $1", [id])).rows[0]) throw new ApiError(404, "not_found", `no scenario ${id}`);
      return (await c.query("SELECT seq, sim_time_seconds, asset_id, event_type, cause_asset_id FROM simulation_events WHERE scenario_id = $1 AND seq > $2 ORDER BY seq LIMIT $3", [id, after, q.limit + 1])).rows;
    });
    const items = rows.slice(0, q.limit).map((r) => ({ seq: r.seq, t: r.sim_time_seconds / 3600, simTimeSeconds: r.sim_time_seconds, asset: r.asset_id, kind: r.event_type, cause: r.cause_asset_id }));
    return { items, nextCursor: rows.length > q.limit ? Buffer.from(String(items.at(-1)!.seq)).toString("base64url") : null };
  });

  app.post("/v1/path/criticality", { schema: { tags: ["risk"], summary: "Capacity, minimum cut and the most critical links between two landing stations, optionally with some assets failed", body: { type: "object", required: ["from", "to"], properties: { from: { type: "string" }, to: { type: "string" }, failures: { type: "array", items: { type: "string" }, maxItems: 20 } } }, response: { 200: Obj, 400: Err, 404: Err } } }, async (req) => {
    const b = req.body as { from: string; to: string; failures?: string[] };
    const n = await network(req);
    for (const id of [b.from, b.to]) if (asset(n, id).type !== "landing_station") throw new ApiError(400, "invalid_request", `${id} is not a landing station`);
    const down = new Set(b.failures ?? []);
    for (const id of down) asset(n, id);
    const idx = new Map(n.nodes.map((x, i) => [x, i]));
    const links = n.assets.filter((l) => isLink(l) && !down.has(l.id) && idx.has(l.from!) && idx.has(l.to!));
    const arcsOf = (skip?: string): Arc[] => links.filter((l) => l.id !== skip).flatMap((l) => [{ from: idx.get(l.from!)!, to: idx.get(l.to!)!, cap: l.capacityTbps!, cost: 0, id: l.id }, { from: idx.get(l.to!)!, to: idx.get(l.from!)!, cap: l.capacityTbps!, cost: 0, id: l.id }]);
    const mf = maxFlow(n.nodes.length, arcsOf(), idx.get(b.from)!, idx.get(b.to)!);
    const used = links.filter((l, k) => mf.arcFlow[2 * k] > 1e-9 || mf.arcFlow[2 * k + 1] > 1e-9);
    const critical = used.map((l) => ({ id: l.id, name: l.name, capacityLossTbps: mf.flow - maxFlow(n.nodes.length, arcsOf(l.id), idx.get(b.from)!, idx.get(b.to)!).flow })).sort((x, y) => y.capacityLossTbps - x.capacityLossTbps);
    const route = routeCapacityAware({ ...n, demands: [{ id: "q", from: b.from, to: b.to, tbps: 1, label: "query" }] }, down).demands[0];
    return { from: b.from, to: b.to, maxCapacityTbps: mf.flow, minCut: [...new Set(mf.cut.map((x) => x.id))], fastestLatencyMs: route.latencyMs, criticalLinks: critical.slice(0, 10) };
  });

  app.get("/v1/regions/:id/resilience", { schema: { tags: ["risk"], params: { type: "object", properties: { id: { type: "string", enum: Object.keys(REGION_NAMES) } } }, response: { 200: Obj, 400: Err } } }, async (req) => {
    const region = (req.params as { id: Region }).id;
    const n = await network(req);
    if (!crits.has(n)) crits.set(n, criticality(n));
    const crit = crits.get(n)!.filter((c) => n.assets.find((a) => a.id === c.id)!.region === region && c.score > 0).slice(0, 10);
    const cuts = (Object.keys(REGION_NAMES) as Region[]).filter((r) => r !== region).map((r) => cutSet(n, region, r)).filter((c) => c.demandTbps > 0);
    return { region, name: REGION_NAMES[region], assets: n.assets.filter((a) => a.region === region).length, critical: crit, cuts };
  });

  app.post("/v1/telemetry", { schema: { hide: true } }, async (req, reply) => {
    const body = typeof req.body === "string" ? JSON.parse(req.body) : req.body;
    if (!body || typeof body !== "object") throw new ApiError(400, "invalid_request", "telemetry sample must be an object");
    await pool.query("INSERT INTO client_telemetry (sample) VALUES ($1)", [body]);
    return reply.code(204).send();
  });

  app.get("/v1/audit", { schema: { tags: ["admin"], security: sec, response: { 200: { type: "object", properties: { items: { type: "array", items: Obj }, chainValid: { type: "boolean" } } }, 401: Err } } }, async (req) => {
    const a = need(req);
    const r = await withTenant(a.org, (c) => c.query("SELECT tenant_id, actor, action, target, detail, prev_hash, hash, at FROM audit_log ORDER BY id"));
    let prev = "genesis", ok = true;
    for (const x of r.rows) { if (x.prev_hash !== prev || sha256(prev + canonical({ tenant: x.tenant_id, actor: x.actor, action: x.action, target: x.target, detail: x.detail })) !== x.hash) ok = false; prev = x.hash; }
    return { items: r.rows.map((x) => ({ actor: x.actor, action: x.action, target: x.target, at: x.at })), chainValid: ok };
  });

  return app;
}
