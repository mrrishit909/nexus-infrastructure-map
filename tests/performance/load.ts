// Load test: concurrent clients on the read paths and the path-criticality query, then concurrent scenario runs (each a full
// 48-hour cascade with rerouting at every state). node tests/performance/load.ts [base] [clients] [seconds]
const [base = "http://127.0.0.1:8490", clients = "32", secs = "10"] = process.argv.slice(2);
const H = { authorization: "Bearer meridian-analyst-demo" };
const q = (a: number[], p: number) => [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(p * a.length))];

async function phase(name: string, worker: (i: number) => Promise<Response | null>, seconds: number, conc: number) {
  const lat: number[] = []; let errors = 0;
  const end = Date.now() + seconds * 1000;
  await Promise.all(Array.from({ length: conc }, async (_, c) => {
    for (let i = c; Date.now() < end; i += conc) {
      const t = performance.now();
      const r = await worker(i).catch(() => null);
      lat.push(performance.now() - t);
      if (!r || r.status >= 400) errors++;
      await r?.arrayBuffer();
    }
  }));
  return { name, requests: lat.length, rps: Math.round(lat.length / seconds), p50: +q(lat, 0.5).toFixed(1), p95: +q(lat, 0.95).toFixed(1), p99: +q(lat, 0.99).toFixed(1), errors };
}

const reads = ["/v1/assets?type=submarine_cable&limit=50", "/v1/assets/SUB-BUD-A/dependencies", "/v1/assets?bbox=-10,35,15,55", "/v1/regions/europe/resilience"];
const r1 = await phase("reads", (i) => fetch(base + reads[i % reads.length], { headers: H }), +secs, +clients);
const pairs = [["LS-FRA", "LS-SIN"], ["LS-LON", "LS-NYC"], ["LS-TYO", "LS-LAX"], ["LS-MUM", "LS-MRS"]];
const r2 = await phase("path criticality", (i) => fetch(base + "/v1/path/criticality", { method: "POST", headers: { ...H, "content-type": "application/json" }, body: JSON.stringify({ from: pairs[i % 4][0], to: pairs[i % 4][1], failures: i % 2 ? ["NX-14"] : [] }) }), +secs, +clients);
const sc = await (await fetch(base + "/v1/scenarios", { method: "POST", headers: { ...H, "content-type": "application/json", "idempotency-key": crypto.randomUUID() }, body: JSON.stringify({ name: "load", initialFailures: [{ asset: "NX-14", start: 0 }, { asset: "SUB-BUD-A", start: 1 }] }) })).json();
const r3 = await phase("scenario runs", () => fetch(`${base}/v1/scenarios/${sc.id}/run`, { method: "POST", headers: { ...H, "content-type": "application/json", "idempotency-key": crypto.randomUUID() }, body: "{}" }), +secs, 8);
console.log(JSON.stringify({ base, clients: +clients, seconds: +secs, phases: [r1, r2, r3] }, null, 1));
