// Loads the synthetic network (the same generator the fixtures come from) into Postgres as the owner, plus the demo tenant's
// private layer. Idempotent; --reset truncates first. Demo tokens are local-only and listed in the README.
import pg from "pg";
import { generateNetwork, privateAssets, type Asset, type Dependency } from "../../../packages/domain/src/index.ts";
import { sha256 } from "./db.ts";

export const ORGS = [
  { id: "6e1d0c3a-0000-4000-8000-000000000001", slug: "meridian", name: "Meridian Telecom", plan: "enterprise" },
  { id: "6e1d0c3a-0000-4000-8000-000000000002", slug: "harbor", name: "Harbor Re (insurer)", plan: "resilience" },
] as const;
export const TOKENS = [
  { token: "meridian-analyst-demo", org: "meridian", role: "operator" },
  { token: "meridian-viewer-demo", org: "meridian", role: "viewer" },
  { token: "harbor-analyst-demo", org: "harbor", role: "operator" },
] as const;

const geom = (a: Asset) => (a.at ? { type: "Point", coordinates: [a.at.lon, a.at.lat] } : a.path ? { type: "LineString", coordinates: a.path.map((p) => [p.lon, p.lat]) } : null);
export const assetMeta = (a: Asset) => ({ region: a.region, metro: a.metro, from: a.from, to: a.to, lengthKm: a.lengthKm, latencyMs: a.latencyMs, annualFailureRate: a.annualFailureRate, repairHours: a.repairHours, backupHours: a.backupHours });

export async function seed(url = process.env.OWNER_DATABASE_URL ?? "postgresql://nexus:owner-dev-only@127.0.0.1:55490/nexus", reset = false) {
  const n = generateNetwork(7);
  const priv = privateAssets("Meridian Telecom");
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  await c.query("BEGIN");
  if (reset) await c.query("TRUNCATE simulation_events, scenarios, demands, dependencies, infrastructure_assets, api_tokens, idempotency_keys, audit_log, client_telemetry, organizations CASCADE");
  if ((await c.query("SELECT count(*)::int AS n FROM infrastructure_assets")).rows[0].n > 0 && !reset) { await c.query("ROLLBACK"); await c.end(); console.log(JSON.stringify({ msg: "already seeded" })); return; }
  for (const o of ORGS) await c.query("INSERT INTO organizations (id, slug, name, plan) VALUES ($1,$2,$3,$4)", [o.id, o.slug, o.name, o.plan]);
  for (const t of TOKENS) await c.query("INSERT INTO api_tokens (token_sha256, organization_id, role, label) VALUES ($1,$2,$3,$4)", [sha256(t.token), ORGS.find((o) => o.slug === t.org)!.id, t.role, t.token]);
  const insA = (a: Asset, tenant: string | null) => c.query("INSERT INTO infrastructure_assets (id, tenant_id, asset_type, name, owner_org, capacity, geom, metadata, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'seed')",
    [a.id, tenant, a.type, a.name, a.owner, a.capacityTbps ?? null, geom(a), assetMeta(a)]);
  const insD = (d: Dependency, tenant: string | null) => c.query("INSERT INTO dependencies (id, tenant_id, upstream_asset_id, downstream_asset_id, dependency_type, weight, redundancy_group) VALUES ($1,$2,$3,$4,$5,$6,$7)",
    [d.id, tenant, d.upstream, d.downstream, d.type, d.weight, d.group]);
  for (const a of n.assets) await insA(a, null);
  for (const d of n.dependencies) await insD(d, null);
  for (const a of priv.assets) await insA(a, ORGS[0].id);
  for (const d of priv.dependencies) await insD(d, ORGS[0].id);
  for (const d of n.demands) await c.query("INSERT INTO demands VALUES ($1,$2,$3,$4,$5)", [d.id, d.from, d.to, d.tbps, d.label]);
  await c.query("COMMIT");
  await c.end();
  console.log(JSON.stringify({ msg: "seeded", assets: n.assets.length, privateAssets: priv.assets.length, dependencies: n.dependencies.length }));
}

if (import.meta.url === `file://${process.argv[1]}`) await seed(undefined, process.argv.includes("--reset"));
