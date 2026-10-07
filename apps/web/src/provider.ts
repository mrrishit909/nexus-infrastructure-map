// Data providers. The public sandbox uses StaticProvider (bundled synthetic fixtures, private layer added client-side to show what
// a tenant would see); the Docker stack builds with NEXT_PUBLIC_API_URL and uses ApiProvider, where the private layer only comes
// back for the tenant that owns it (row-level security).
import { withPrivate, type Interval, type Network } from "@nexus/domain";
import { traceparent } from "@nexus/telemetry";
import { NexusClient } from "@nexus/sdk";

export interface Analysis {
  scenario: { name: string; failures: Interval[]; horizon: number };
  criticality: { id: string; name: string; type: string; probability: number; impactTbpsH: number; dcH: number; redundancy: number | null; score: number }[];
  cuts: { label: string; capacityTbps: number; demandTbps: number; links: string[] }[];
  monteCarlo: { years: number; meanTbpsH: number; ci90: [number, number]; p50: number; p95: number; p99: number; meanDcH: number; meanUnservedTbpsH: number; histogram: { binWidth: number; counts: number[] } };
  remedies: { base: { scenarioTbpsH: number; annual: { years: number; meanTbpsH: number } }; options: { id: string; title: string; costM: number; annualReduction: number; annualReductionCi90: [number, number]; perMillion: number }[] };
  definitions: { degradedTraffic: string; headroom: number };
}

export interface DataProvider {
  readonly kind: "static" | "api";
  loadNetwork(privateLayer: boolean): Promise<Network>;
  loadAnalysis(): Promise<Analysis>;
  /** persist a scenario run (API only; the static sandbox keeps it in the URL) */
  saveScenario(name: string, failures: Interval[], seed: number): Promise<{ id: string } | null>;
}

const base = process.env.NEXT_PUBLIC_BASE_PATH ?? "";
async function getJson<T>(url: string): Promise<T> {
  const r = await fetch(url, { headers: { traceparent: traceparent() } });
  if (!r.ok) throw new Error(`${r.status} ${r.statusText}`);
  return r.json() as Promise<T>;
}

export class StaticProvider implements DataProvider {
  readonly kind = "static" as const;
  private net?: Promise<Network>;
  async loadNetwork(privateLayer: boolean) {
    this.net ??= getJson<Network>(`${base}/data/network.json`);
    return withPrivate(await this.net, privateLayer ? "Meridian Telecom" : null);
  }
  loadAnalysis() { return getJson<Analysis>(`${base}/data/analysis.json`); }
  async saveScenario() { return null; }
}

export class ApiProvider implements DataProvider {
  readonly kind = "api" as const;
  private client: NexusClient;
  private tokens: { tenant: string; public: string };
  constructor(url: string, tokens: { tenant: string; public: string }) { this.tokens = tokens; this.client = new NexusClient(url, tokens.public); }
  async loadNetwork(privateLayer: boolean) { return new NexusClient(this.client.base, privateLayer ? this.tokens.tenant : this.tokens.public).network(); }
  loadAnalysis() { return this.client.analysis() as Promise<Analysis>; }
  async saveScenario(name: string, failures: Interval[], seed: number) {
    const s = await new NexusClient(this.client.base, this.tokens.tenant).createScenario({ name, initialFailures: failures, parameters: { seed, horizonHours: 48 } });
    await new NexusClient(this.client.base, this.tokens.tenant).runScenario(s.id);
    return { id: s.id };
  }
}

export function makeProvider(): DataProvider {
  const api = process.env.NEXT_PUBLIC_API_URL;
  return api ? new ApiProvider(api, { tenant: "meridian-analyst-demo", public: "harbor-analyst-demo" }) : new StaticProvider();
}
