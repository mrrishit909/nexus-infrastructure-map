// API contract, authorization matrix, tenant isolation of private layers, idempotency, deterministic replay and rate limits,
// against a real Postgres. Every response body is validated against the OpenAPI document the server publishes.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Ajv } from "ajv";
import pg from "pg";
import { migrate } from "../src/migrate.ts";
import { seed } from "../src/seed.ts";
import { build } from "../src/server.ts";
import { pool } from "../src/db.ts";

type App = Awaited<ReturnType<typeof build>>;
let app: App;
let spec: { paths: Record<string, Record<string, { responses: Record<string, { content?: { "application/json"?: { schema: object } } }> }>> };
const ajv = new Ajv({ strict: false, allErrors: true });
ajv.addFormat("uuid", /^[0-9a-f-]{36}$/).addFormat("date-time", (s: string) => !Number.isNaN(Date.parse(s)));
const MER = { authorization: "Bearer meridian-analyst-demo" }, VIEW = { authorization: "Bearer meridian-viewer-demo" }, HAR = { authorization: "Bearer harbor-analyst-demo" };
let k = 0;
const key = () => ({ "idempotency-key": `test-key-${String(++k).padStart(4, "0")}` });

async function call(method: "GET" | "POST", url: string, headers: Record<string, string> = {}, body?: unknown, route?: string) {
  const r = await app.inject({ method, url, headers: body ? { "content-type": "application/json", ...headers } : headers, payload: body ? JSON.stringify(body) : undefined });
  const schema = spec.paths[route ?? url.split("?")[0]]?.[method.toLowerCase()]?.responses?.[String(r.statusCode)]?.content?.["application/json"]?.schema;
  if (schema && r.headers["content-type"]?.toString().includes("json") && !ajv.validate(schema, r.json())) throw new Error(`${method} ${url} ${r.statusCode} does not match its OpenAPI schema: ${ajv.errorsText()}`);
  return r;
}

beforeAll(async () => {
  await migrate();
  await seed(undefined, true);
  app = await build({ logger: false, rateLimit: 40, mail: null });
  await app.ready();
  spec = app.swagger() as unknown as typeof spec;
}, 120_000);
afterAll(async () => { await app.close(); await pool.end(); });

describe("contract", () => {
  it("publishes OpenAPI 3.1 covering the blueprint's endpoints", () => {
    const s = app.swagger() as { openapi: string; paths: Record<string, unknown> };
    expect(s.openapi).toBe("3.1.0");
    for (const p of ["/v1/assets", "/v1/assets/{id}/dependencies", "/v1/scenarios", "/v1/scenarios/{id}/run", "/v1/scenarios/{id}/events", "/v1/path/criticality", "/v1/regions/{id}/resilience"])
      expect(Object.keys(s.paths)).toContain(p);
  });
  it("lists assets with type and bbox filters and cursor pagination", async () => {
    const a = await call("GET", "/v1/assets?type=submarine_cable&limit=10");
    expect(a.json().items).toHaveLength(10);
    const b = await call("GET", `/v1/assets?type=submarine_cable&limit=50&cursor=${a.json().nextCursor}`);
    expect(b.json().items).toHaveLength(21);
    expect(b.json().nextCursor).toBeNull();
    const eu = (await call("GET", "/v1/assets?type=landing_station&bbox=-10,35,15,55")).json().items.map((x: { id: string }) => x.id);
    expect(eu).toEqual(expect.arrayContaining(["LS-LON", "LS-MRS", "LS-BUD"]));
    expect(eu).not.toContain("LS-NYC");
    expect((await call("GET", "/v1/assets?bbox=nope")).statusCode).toBe(400);
  });
  it("returns dependencies and everything downstream", async () => {
    const r = await call("GET", "/v1/assets/SUB-BUD-A/dependencies", {}, undefined, "/v1/assets/{id}/dependencies");
    expect(r.json().downstream.map((d: { downstream: string }) => d.downstream)).toContain("LS-BUD");
    expect(r.json().reach).toEqual(expect.arrayContaining(["NX-01", "NX-03", "TL-01"]));
    expect((await call("GET", "/v1/assets/NOPE-1/dependencies", {}, undefined, "/v1/assets/{id}/dependencies")).statusCode).toBe(404);
  });
});

describe("private layers and authorization", () => {
  it("a tenant's private assets are visible only to that tenant (row-level security)", async () => {
    const pub = (await call("GET", "/v1/network")).json(), mer = (await call("GET", "/v1/network", MER)).json(), har = (await call("GET", "/v1/network", HAR)).json();
    expect(pub.assets.some((a: { id: string }) => a.id === "PV-LINK-1")).toBe(false);
    expect(har.assets.some((a: { id: string }) => a.id === "PV-LINK-1")).toBe(false);
    expect(mer.assets.some((a: { id: string }) => a.id === "PV-LINK-1")).toBe(true);
    expect(mer.assets.length).toBe(pub.assets.length + 2);
    expect((await call("GET", "/v1/assets/PV-DC-1/dependencies", HAR, undefined, "/v1/assets/{id}/dependencies")).statusCode).toBe(404);
    expect((await call("GET", "/v1/assets/PV-DC-1/dependencies", MER, undefined, "/v1/assets/{id}/dependencies")).statusCode).toBe(200);
    // another tenant cannot fail an asset it cannot see
    const r = await call("POST", "/v1/scenarios", { ...HAR, ...key() }, { name: "probe", initialFailures: [{ asset: "PV-LINK-1", start: 0 }] });
    expect(r.statusCode).toBe(404);
  });
  it("the database itself refuses cross-tenant reads and writes, and an empty tenant setting means none", async () => {
    const c = new pg.Client({ connectionString: process.env.DATABASE_URL ?? "postgresql://nexus_app:app-dev-only@127.0.0.1:55490/nexus" });
    await c.connect();
    expect((await c.query("SELECT count(*)::int n FROM infrastructure_assets WHERE tenant_id IS NOT NULL")).rows[0].n).toBe(0);
    await c.query("SELECT set_config('app.tenant', '', false)");
    expect((await c.query("SELECT count(*)::int n FROM scenarios")).rows[0].n).toBe(0); // '' -> NULL, not a cast error
    const harbor = (await c.query("SELECT id FROM organizations WHERE slug = 'harbor'")).rows[0].id;
    await c.query("BEGIN"); await c.query("SELECT set_config('app.tenant', $1, true)", [harbor]);
    expect((await c.query("SELECT count(*)::int n FROM infrastructure_assets WHERE id LIKE 'PV-%'")).rows[0].n).toBe(0);
    await expect(c.query("INSERT INTO infrastructure_assets (id, tenant_id, asset_type) SELECT 'X-1', id, 'port' FROM organizations WHERE slug = 'meridian'")).rejects.toThrow(/row-level security/);
    await c.query("ROLLBACK"); await c.end();
  });
  it("authz matrix: anonymous can read the shared map; scenarios need a token; viewers cannot run them", async () => {
    expect((await call("POST", "/v1/scenarios", key(), { name: "x", initialFailures: [{ asset: "NX-14", start: 0 }] })).statusCode).toBe(401);
    expect((await call("POST", "/v1/scenarios", { authorization: "Bearer wrong", ...key() }, { name: "x", initialFailures: [{ asset: "NX-14", start: 0 }] })).statusCode).toBe(401);
    expect((await call("POST", "/v1/scenarios", { ...VIEW, ...key() }, { name: "x", initialFailures: [{ asset: "NX-14", start: 0 }] })).statusCode).toBe(403);
    expect((await call("GET", "/v1/assets")).statusCode).toBe(200);
  });
});

describe("scenarios", () => {
  let id = "";
  it("creates (idempotently), runs, stores events, and replays identically", async () => {
    const body = { name: "Red Sea cut, Bude substation", initialFailures: [{ asset: "NX-14", start: 0 }, { asset: "SUB-BUD-A", start: 1 }], parameters: { seed: 1, horizonHours: 48 } };
    const h = key();
    const a = await call("POST", "/v1/scenarios", { ...MER, ...h }, body);
    expect(a.statusCode).toBe(201);
    id = a.json().id;
    expect(a.json().initialFailures[0].end).toBe(240);
    const again = await call("POST", "/v1/scenarios", { ...MER, ...h }, body);
    expect(again.json().id).toBe(id);
    expect(again.headers["idempotent-replayed"]).toBe("true");
    expect((await call("POST", "/v1/scenarios", { ...MER, ...h }, { ...body, name: "other" })).statusCode).toBe(409);
    expect((await call("POST", "/v1/scenarios", MER, body)).statusCode).toBe(400); // no Idempotency-Key
    const run = await call("POST", `/v1/scenarios/${id}/run`, { ...MER, ...key() }, {}, "/v1/scenarios/{id}/run");
    expect(run.statusCode).toBe(200);
    expect(run.json().unservedTbpsH).toBeGreaterThan(0);
    expect(run.json().worstHotLinks.length).toBeGreaterThan(3);
    const ev = await call("GET", `/v1/scenarios/${id}/events?limit=5`, MER, undefined, "/v1/scenarios/{id}/events");
    expect(ev.json().items).toHaveLength(5);
    expect(ev.json().items[0]).toMatchObject({ seq: 0, t: 0, asset: "NX-14", kind: "failed" });
    const rest = await call("GET", `/v1/scenarios/${id}/events?limit=500&cursor=${ev.json().nextCursor}`, MER, undefined, "/v1/scenarios/{id}/events");
    const all = [...ev.json().items, ...rest.json().items];
    expect(all.find((e) => e.asset === "LS-BUD" && e.kind === "backup_exhausted").t).toBe(13);
    // deterministic replay: same inputs and seed, same events
    const run2 = await call("POST", `/v1/scenarios/${id}/run`, { ...MER, ...key() }, {}, "/v1/scenarios/{id}/run");
    expect(run2.json()).toEqual(run.json());
    const all2 = (await call("GET", `/v1/scenarios/${id}/events?limit=500`, MER, undefined, "/v1/scenarios/{id}/events")).json().items;
    expect(all2).toEqual(all);
  });
  it("another tenant cannot see the scenario or its events", async () => {
    expect((await call("GET", `/v1/scenarios/${id}/events`, HAR, undefined, "/v1/scenarios/{id}/events")).statusCode).toBe(404);
    expect((await call("POST", `/v1/scenarios/${id}/run`, { ...HAR, ...key() }, {}, "/v1/scenarios/{id}/run")).statusCode).toBe(404);
  });
  it("validates inputs", async () => {
    expect((await call("POST", "/v1/scenarios", { ...MER, ...key() }, { name: "x", initialFailures: [] })).statusCode).toBe(400);
    expect((await call("POST", "/v1/scenarios", { ...MER, ...key() }, { name: "x", initialFailures: [{ asset: "nx-14; drop", start: 0 }] })).statusCode).toBe(400);
    expect((await call("POST", "/v1/scenarios", { ...MER, ...key() }, { name: "x", initialFailures: [{ asset: "NX-14", start: 99 }] })).statusCode).toBe(400);
  });
  it("keeps a valid hash-chained audit log per tenant", async () => {
    const a = (await call("GET", "/v1/audit", MER)).json();
    expect(a.items.map((x: { action: string }) => x.action)).toEqual(["scenario.create", "scenario.run", "scenario.run"]);
    expect(a.chainValid).toBe(true);
    expect((await call("GET", "/v1/audit", HAR)).json().items).toHaveLength(0);
  });
});

describe("risk endpoints", () => {
  it("path criticality: max capacity, min cut and the links whose loss costs the most", async () => {
    const r = (await call("POST", "/v1/path/criticality", {}, { from: "LS-FRA", to: "LS-SIN" })).json();
    expect(r.maxCapacityTbps).toBeGreaterThan(100);
    expect(r.minCut.length).toBeGreaterThan(0);
    expect(r.criticalLinks[0].capacityLossTbps).toBeGreaterThan(0);
    const cut = (await call("POST", "/v1/path/criticality", {}, { from: "LS-FRA", to: "LS-SIN", failures: ["NX-14"] })).json();
    expect(cut.maxCapacityTbps).toBeLessThan(r.maxCapacityTbps);
    expect(cut.fastestLatencyMs).toBeGreaterThan(r.fastestLatencyMs);
    expect((await call("POST", "/v1/path/criticality", {}, { from: "SUB-BUD-A", to: "LS-SIN" })).statusCode).toBe(400);
  });
  it("region resilience: critical assets and cuts to other regions", async () => {
    const r = (await call("GET", "/v1/regions/europe/resilience", {}, undefined, "/v1/regions/{id}/resilience")).json();
    expect(r.cuts.length).toBeGreaterThan(2);
    expect(r.critical.length).toBeGreaterThan(0);
    expect((await call("GET", "/v1/regions/atlantis/resilience", {}, undefined, "/v1/regions/{id}/resilience")).statusCode).toBe(400);
  });
});

describe("operations", () => {
  it("propagates the caller's trace id, returns structured errors and RED metrics", async () => {
    const tp = "00-0123456789abcdef0123456789abcdef-0123456789abcdef-01";
    const r = await app.inject({ method: "GET", url: "/v1/assets/NOPE/dependencies", headers: { traceparent: tp } });
    expect(String(r.headers.traceparent)).toContain("0123456789abcdef0123456789abcdef");
    expect(r.json().error).toMatchObject({ code: "not_found", traceId: "0123456789abcdef0123456789abcdef" });
    expect((await app.inject({ method: "GET", url: "/metrics" })).body).toMatch(/nexus_request_latency_ms\{route="GET \/v1\/assets",quantile="0.95"\}/);
  });
  it("rate-limits per credential with headers", async () => {
    let last = 200;
    for (let i = 0; i < 60 && last !== 429; i++) last = (await app.inject({ method: "GET", url: "/v1/assets?limit=1", headers: VIEW })).statusCode;
    expect(last).toBe(429);
    const r = await app.inject({ method: "GET", url: "/v1/assets?limit=1", headers: VIEW });
    expect(r.headers["retry-after"]).toBeDefined();
    expect(r.json().error.code).toBe("rate_limited");
  });
});
