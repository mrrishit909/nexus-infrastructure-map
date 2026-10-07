// The synthetic infrastructure network. Places are real coastal cities (approximate public coordinates) so the map reads
// correctly, but every asset, name, capacity, route and dependency is invented: this is not a map of real cables or facilities.
import { distanceKm, lengthKm, route, type LatLon } from "./geo.ts";
import { rng } from "./rng.ts";

export type AssetType = "submarine_cable" | "terrestrial_link" | "landing_station" | "data_center" | "substation" | "power_plant" | "pipeline" | "port";
export type Region = "north_america" | "south_america" | "europe" | "africa" | "middle_east" | "south_asia" | "east_asia" | "oceania";

export interface Asset {
  id: string;
  type: AssetType;
  name: string;
  owner: string; // synthetic owner org
  region: Region;
  metro?: string;
  at?: LatLon; // point assets
  path?: LatLon[]; // linear assets
  from?: string; // linear telecom assets: endpoint node ids (landing stations / metros)
  to?: string;
  capacityTbps?: number;
  lengthKm?: number;
  latencyMs?: number;
  annualFailureRate: number; // expected failures per year
  repairHours: number; // median repair time
  backupHours?: number; // on-site generator autonomy, hours (0 = none)
  tenant?: string; // set for a tenant's private assets
}

export interface Dependency {
  id: string;
  upstream: string; // supplier asset
  downstream: string; // dependent asset
  type: "power" | "fuel" | "telecom";
  weight: number; // share of the downstream asset's need this supplier covers within its group
  group: string; // redundancy group: the downstream asset loses this need only if every member of the group is down
}

export interface Demand { id: string; from: string; to: string; tbps: number; label: string }

export interface Network {
  version: string;
  seed: number;
  assets: Asset[];
  dependencies: Dependency[];
  demands: Demand[];
  /** telecom graph nodes: landing stations and metros */
  nodes: string[];
}

interface Metro { key: string; name: string; region: Region; at: LatLon; dc: number; port?: boolean }

// approximate coordinates of real coastal cities (public geography)
export const METROS: Metro[] = [
  { key: "nyc", name: "New York", region: "north_america", at: { lat: 40.71, lon: -74.0 }, dc: 2, port: true },
  { key: "vab", name: "Virginia Beach", region: "north_america", at: { lat: 36.85, lon: -75.98 }, dc: 3 },
  { key: "mia", name: "Miami", region: "north_america", at: { lat: 25.76, lon: -80.19 }, dc: 1, port: true },
  { key: "lax", name: "Los Angeles", region: "north_america", at: { lat: 34.05, lon: -118.24 }, dc: 2, port: true },
  { key: "sea", name: "Seattle", region: "north_america", at: { lat: 47.6, lon: -122.33 }, dc: 1 },
  { key: "hnl", name: "Honolulu", region: "oceania", at: { lat: 21.31, lon: -157.86 }, dc: 0 },
  { key: "for", name: "Fortaleza", region: "south_america", at: { lat: -3.73, lon: -38.52 }, dc: 0 },
  { key: "sao", name: "São Paulo", region: "south_america", at: { lat: -23.55, lon: -46.63 }, dc: 2, port: true },
  { key: "bud", name: "Bude", region: "europe", at: { lat: 50.83, lon: -4.55 }, dc: 0 },
  { key: "lon", name: "London", region: "europe", at: { lat: 51.5, lon: -0.13 }, dc: 3 },
  { key: "ams", name: "Amsterdam", region: "europe", at: { lat: 52.37, lon: 4.9 }, dc: 2, port: true },
  { key: "fra", name: "Frankfurt", region: "europe", at: { lat: 50.11, lon: 8.68 }, dc: 3 },
  { key: "lis", name: "Lisbon", region: "europe", at: { lat: 38.72, lon: -9.14 }, dc: 1 },
  { key: "mrs", name: "Marseille", region: "europe", at: { lat: 43.3, lon: 5.37 }, dc: 2, port: true },
  { key: "alx", name: "Alexandria", region: "africa", at: { lat: 31.2, lon: 29.92 }, dc: 0, port: true },
  { key: "suz", name: "Suez", region: "africa", at: { lat: 29.97, lon: 32.55 }, dc: 0 },
  { key: "jed", name: "Jeddah", region: "middle_east", at: { lat: 21.49, lon: 39.19 }, dc: 1, port: true },
  { key: "dji", name: "Djibouti", region: "africa", at: { lat: 11.59, lon: 43.15 }, dc: 0, port: true },
  { key: "fuj", name: "Fujairah", region: "middle_east", at: { lat: 25.13, lon: 56.33 }, dc: 1 },
  { key: "mum", name: "Mumbai", region: "south_asia", at: { lat: 19.08, lon: 72.88 }, dc: 2, port: true },
  { key: "che", name: "Chennai", region: "south_asia", at: { lat: 13.08, lon: 80.27 }, dc: 1 },
  { key: "sin", name: "Singapore", region: "east_asia", at: { lat: 1.35, lon: 103.82 }, dc: 3, port: true },
  { key: "hkg", name: "Hong Kong", region: "east_asia", at: { lat: 22.32, lon: 114.17 }, dc: 2, port: true },
  { key: "tyo", name: "Tokyo", region: "east_asia", at: { lat: 35.68, lon: 139.69 }, dc: 3 },
  { key: "pus", name: "Busan", region: "east_asia", at: { lat: 35.18, lon: 129.08 }, dc: 1, port: true },
  { key: "gum", name: "Guam", region: "oceania", at: { lat: 13.44, lon: 144.79 }, dc: 0 },
  { key: "syd", name: "Sydney", region: "oceania", at: { lat: -33.87, lon: 151.21 }, dc: 2, port: true },
  { key: "per", name: "Perth", region: "oceania", at: { lat: -31.95, lon: 115.86 }, dc: 1 },
  { key: "los", name: "Lagos", region: "africa", at: { lat: 6.52, lon: 3.38 }, dc: 1, port: true },
  { key: "cpt", name: "Cape Town", region: "africa", at: { lat: -33.92, lon: 18.42 }, dc: 1, port: true },
  { key: "mba", name: "Mombasa", region: "africa", at: { lat: -4.04, lon: 39.67 }, dc: 0, port: true },
];

// [name, from, to, Tbps per direction, sea waypoints between the ends]
const CABLES: [string, string, string, number, LatLon[]][] = [
  ["Atlantis North", "nyc", "bud", 180, []],
  ["Atlantis South", "vab", "lis", 160, []],
  ["Meridian West", "vab", "bud", 220, []],
  ["Equator Link", "mia", "for", 60, []],
  ["Southern Cross Atlantic", "for", "lis", 70, [{ lat: 15, lon: -25 }]],
  ["Gulf Express", "for", "los", 40, []],
  ["Brazil Spine", "for", "sao", 90, [{ lat: -13, lon: -36 }]],
  ["West Africa Coast", "lis", "los", 50, [{ lat: 25, lon: -18 }, { lat: 10, lon: -18 }]],
  ["Benguela", "los", "cpt", 45, [{ lat: -8, lon: 8 }]],
  ["Cape Route", "cpt", "mba", 40, [{ lat: -36, lon: 26 }, { lat: -26, lon: 36 }]],
  ["Horn Express", "mba", "dji", 50, [{ lat: 4, lon: 48 }]],
  ["Med Gateway", "mrs", "alx", 200, [{ lat: 37, lon: 12 }]],
  ["Med Gateway 2", "mrs", "alx", 140, [{ lat: 36, lon: 15 }]],
  ["Red Sea North", "suz", "jed", 210, []],
  ["Red Sea South", "jed", "dji", 200, []],
  ["Arabian Arc", "dji", "mum", 170, [{ lat: 13, lon: 52 }]],
  ["Gulf Spur", "fuj", "mum", 80, []],
  ["Indian Ocean Direct", "mum", "sin", 150, [{ lat: 8, lon: 76 }, { lat: 5, lon: 82 }, { lat: 5, lon: 95 }]],
  ["Bay Link", "che", "sin", 120, [{ lat: 7, lon: 86 }, { lat: 5, lon: 95 }]],
  ["South China Sea", "sin", "hkg", 160, [{ lat: 10, lon: 110 }]],
  ["Kuroshio", "hkg", "tyo", 150, [{ lat: 26, lon: 125 }]],
  ["Korea Strait", "pus", "tyo", 90, []],
  ["Pacific Crossing", "lax", "tyo", 250, [{ lat: 38, lon: -160 }]],
  ["North Pacific", "sea", "tyo", 200, [{ lat: 48, lon: -170 }]],
  ["Island Hop East", "lax", "hnl", 80, []],
  ["Island Hop West", "hnl", "gum", 70, []],
  ["Guam Asia", "gum", "hkg", 90, [{ lat: 18, lon: 128 }]],
  ["Coral Sea", "syd", "gum", 70, [{ lat: -10, lon: 152 }]],
  ["Tasman Pacific", "syd", "lax", 90, [{ lat: -15, lon: -170 }, { lat: 10, lon: -140 }]],
  ["Indian Ocean South", "per", "sin", 80, [{ lat: -15, lon: 108 }]],
  ["Gulf Bridge", "jed", "fuj", 60, [{ lat: 13, lon: 52 }, { lat: 22, lon: 60 }]],
];

// [from, to, Tbps] land backhaul between metros
const LAND: [string, string, number][] = [
  ["bud", "lon", 300], ["lon", "ams", 300], ["lon", "fra", 260], ["ams", "fra", 300], ["fra", "mrs", 220], ["lis", "mrs", 160], ["lon", "lis", 120],
  ["nyc", "vab", 400], ["vab", "mia", 260], ["nyc", "lax", 300], ["lax", "sea", 300], ["alx", "suz", 260], ["mum", "che", 200],
  ["sao", "for", 100], ["tyo", "pus", 60], ["syd", "per", 60],
];

// demands between metro pairs, Tbps each way (synthetic)
const DEMANDS: [string, string, number][] = [
  ["fra", "vab", 150], ["lon", "nyc", 120], ["fra", "sin", 110], ["lon", "mum", 60], ["mrs", "sin", 60], ["fra", "tyo", 50],
  ["vab", "tyo", 120], ["lax", "hkg", 70], ["sea", "tyo", 60], ["vab", "sao", 45], ["lis", "sao", 20], ["fra", "los", 25],
  ["lon", "cpt", 15], ["fra", "jed", 30], ["fra", "fuj", 20], ["sin", "syd", 45], ["tyo", "syd", 25], ["hkg", "sin", 70],
  ["mum", "sin", 60], ["fuj", "mum", 25], ["jed", "mum", 20], ["tyo", "pus", 25], ["lax", "syd", 30], ["mba", "mum", 10],
];

const LAT_MS_PER_KM = 0.0049 * 1.15; // light in fibre ~4.9 us/km, plus 15% for slack and equipment

export function generateNetwork(seed = 7): Network {
  const r = rng(seed);
  const assets: Asset[] = [];
  const deps: Dependency[] = [];
  const m = new Map(METROS.map((x) => [x.key, x]));
  const owners = ["Meridian Telecom", "Tidewater Networks", "Coral Fibre", "Atlas Grid", "Harborline"];
  const dep = (upstream: string, downstream: string, type: Dependency["type"], group: string, weight = 1) =>
    deps.push({ id: `D-${deps.length + 1}`, upstream, downstream, type, group, weight });

  for (const x of METROS) {
    // power: two substations in the big metros, one elsewhere; small landing towns share one substation with everything
    const nSub = x.dc >= 2 ? 2 : 1;
    for (let k = 0; k < nSub; k++)
      assets.push({ id: `SUB-${x.key.toUpperCase()}-${"AB"[k]}`, type: "substation", name: `${x.name} substation ${"AB"[k]}`, owner: "Atlas Grid", region: x.region, metro: x.key,
        at: { lat: x.at.lat + 0.25 * (k ? 1 : -1), lon: x.at.lon + 0.35 }, annualFailureRate: 0.04 + r.u() * 0.03, repairHours: 18 + r.u() * 30 });
    const plant = `PLANT-${x.key.toUpperCase()}`;
    assets.push({ id: plant, type: "power_plant", name: `${x.name} power plant`, owner: "Atlas Grid", region: x.region, metro: x.key, at: { lat: x.at.lat - 0.6, lon: x.at.lon - 0.5 }, annualFailureRate: 0.08, repairHours: 72 });
    for (let k = 0; k < nSub; k++) dep(plant, `SUB-${x.key.toUpperCase()}-${"AB"[k]}`, "power", "supply", 0.7);
    // the grid import: each substation also has a second supply line, so one plant outage does not black out a metro on its own
    for (let k = 0; k < nSub; k++) dep(`SUB-${x.key.toUpperCase()}-${"AB"[nSub - 1 - k]}`, `SUB-${x.key.toUpperCase()}-${"AB"[k]}`, "power", "supply", 0.3);
    // landing station / metro switching node
    const ls = `LS-${x.key.toUpperCase()}`;
    const backup = x.key === "mrs" ? 8 : x.dc >= 2 ? 48 : 12;
    assets.push({ id: ls, type: "landing_station", name: `${x.name} landing station`, owner: owners[r.int(0, owners.length - 1)], region: x.region, metro: x.key, at: x.at,
      annualFailureRate: 0.02, repairHours: 24, backupHours: backup });
    // landing stations hang off substation A only (that is the single point of failure the demo finds); big metros also have B
    dep(`SUB-${x.key.toUpperCase()}-A`, ls, "power", "grid", 1);
    if (nSub > 1 && x.key !== "mrs") dep(`SUB-${x.key.toUpperCase()}-B`, ls, "power", "grid", 1);
    for (let k = 0; k < x.dc; k++) {
      const id = `DC-${x.key.toUpperCase()}-${k + 1}`;
      assets.push({ id, type: "data_center", name: `${x.name} data centre ${k + 1}`, owner: owners[r.int(0, owners.length - 1)], region: x.region, metro: x.key,
        at: { lat: x.at.lat + 0.4 * Math.cos(k * 2.1), lon: x.at.lon + 0.5 * Math.sin(k * 2.1) }, annualFailureRate: 0.01, repairHours: 12, backupHours: 72 });
      dep(`SUB-${x.key.toUpperCase()}-A`, id, "power", "grid", 1);
      if (nSub > 1) dep(`SUB-${x.key.toUpperCase()}-B`, id, "power", "grid", 1);
      dep(ls, id, "telecom", "uplink", 1);
    }
    if (x.port) {
      const id = `PORT-${x.key.toUpperCase()}`;
      assets.push({ id, type: "port", name: `Port of ${x.name}`, owner: "Harborline", region: x.region, metro: x.key, at: { lat: x.at.lat - 0.3, lon: x.at.lon + 0.6 }, annualFailureRate: 0.03, repairHours: 36, backupHours: 6 });
      dep(`SUB-${x.key.toUpperCase()}-A`, id, "power", "grid", 1);
      dep(ls, id, "telecom", "uplink", 1);
    }
  }
  // pipelines feed some plants (fuel); a pipeline outage takes the plant down once its stored fuel runs out
  const PIPES: [string, LatLon[], string[]][] = [
    ["Levant Gas Line", [{ lat: 31.5, lon: 34.5 }, { lat: 31.2, lon: 29.92 }], ["alx", "suz"]],
    ["Rhône Gas Line", [{ lat: 47.5, lon: 7.5 }, { lat: 43.3, lon: 5.37 }], ["mrs"]],
    ["North Sea Line", [{ lat: 56.5, lon: 3.0 }, { lat: 52.37, lon: 4.9 }, { lat: 51.5, lon: -0.13 }], ["ams", "lon"]],
    ["Gulf Coast Line", [{ lat: 29.7, lon: -95.4 }, { lat: 33.5, lon: -84.4 }, { lat: 36.85, lon: -75.98 }], ["vab"]],
    ["Hijaz Line", [{ lat: 26.3, lon: 50.1 }, { lat: 21.49, lon: 39.19 }], ["jed"]],
    ["Malacca Line", [{ lat: 4.2, lon: 101.0 }, { lat: 1.35, lon: 103.82 }], ["sin"]],
  ];
  for (const [name, pts, feeds] of PIPES) {
    const path = route(pts, 150);
    const id = `PIPE-${assets.filter((a) => a.type === "pipeline").length + 1}`;
    assets.push({ id, type: "pipeline", name, owner: "Atlas Grid", region: m.get(feeds[0])!.region, path, lengthKm: lengthKm(path), annualFailureRate: 0.05, repairHours: 96 });
    for (const f of feeds) dep(id, `PLANT-${f.toUpperCase()}`, "fuel", "fuel", 1);
  }
  // cables and land links: telecom edges between landing stations. Cables need power at both landings (via the landing station).
  CABLES.forEach(([name, a, b, cap, via], k) => {
    const path = route([m.get(a)!.at, ...via, m.get(b)!.at], 150);
    const len = lengthKm(path);
    const id = `NX-${String(k + 1).padStart(2, "0")}`;
    assets.push({ id, type: "submarine_cable", name: `${id} ${name}`, owner: owners[k % owners.length], region: m.get(a)!.region, path, from: `LS-${a.toUpperCase()}`, to: `LS-${b.toUpperCase()}`,
      capacityTbps: cap, lengthKm: Math.round(len), latencyMs: +(len * LAT_MS_PER_KM).toFixed(2), annualFailureRate: +(0.1 * (len / 1000)).toFixed(3), repairHours: 240 });
    dep(`LS-${a.toUpperCase()}`, id, "power", "end-a", 1);
    dep(`LS-${b.toUpperCase()}`, id, "power", "end-b", 1);
  });
  LAND.forEach(([a, b, cap], k) => {
    const path = route([m.get(a)!.at, m.get(b)!.at], 100);
    const len = distanceKm(m.get(a)!.at, m.get(b)!.at) * 1.3; // land routes follow roads and rail
    const id = `TL-${String(k + 1).padStart(2, "0")}`;
    assets.push({ id, type: "terrestrial_link", name: `${id} ${m.get(a)!.name}–${m.get(b)!.name}`, owner: "Meridian Telecom", region: m.get(a)!.region, path, from: `LS-${a.toUpperCase()}`, to: `LS-${b.toUpperCase()}`,
      capacityTbps: cap, lengthKm: Math.round(len), latencyMs: +(len * LAT_MS_PER_KM).toFixed(2), annualFailureRate: +(0.25 * (len / 1000)).toFixed(3), repairHours: 12 });
    dep(`LS-${a.toUpperCase()}`, id, "power", "end-a", 1);
    dep(`LS-${b.toUpperCase()}`, id, "power", "end-b", 1);
  });
  const demands: Demand[] = [];
  for (const [a, b, t] of DEMANDS) {
    demands.push({ id: `${a}>${b}`, from: `LS-${a.toUpperCase()}`, to: `LS-${b.toUpperCase()}`, tbps: t / 2, label: `${m.get(a)!.name} → ${m.get(b)!.name}` });
    demands.push({ id: `${b}>${a}`, from: `LS-${b.toUpperCase()}`, to: `LS-${a.toUpperCase()}`, tbps: t / 2, label: `${m.get(b)!.name} → ${m.get(a)!.name}` });
  }
  return { version: "network-v1", seed, assets, dependencies: deps, demands, nodes: METROS.map((x) => `LS-${x.key.toUpperCase()}`) };
}

/** A tenant's private layer: the demo telecom operator's own diverse route and private data centre (visible to it only). */
export function privateAssets(tenant: string): { assets: Asset[]; dependencies: Dependency[] } {
  const m = new Map(METROS.map((x) => [x.key, x]));
  const path = route([m.get("mrs")!.at, { lat: 40, lon: 0 }, m.get("lis")!.at], 100);
  return {
    assets: [
      { id: "PV-LINK-1", type: "terrestrial_link", name: "PV-LINK-1 private Marseille–Lisbon wave", owner: tenant, tenant, region: "europe", path, from: "LS-MRS", to: "LS-LIS", capacityTbps: 40, lengthKm: 1350, latencyMs: 7.6, annualFailureRate: 0.3, repairHours: 12 },
      { id: "PV-DC-1", type: "data_center", name: "Private edge site, Frankfurt", owner: tenant, tenant, region: "europe", metro: "fra", at: { lat: 50.4, lon: 8.9 }, annualFailureRate: 0.01, repairHours: 12, backupHours: 24 },
    ],
    dependencies: [
      { id: "PD-1", upstream: "LS-MRS", downstream: "PV-LINK-1", type: "power", group: "end-a", weight: 1 },
      { id: "PD-2", upstream: "LS-LIS", downstream: "PV-LINK-1", type: "power", group: "end-b", weight: 1 },
      { id: "PD-3", upstream: "SUB-FRA-B", downstream: "PV-DC-1", type: "power", group: "grid", weight: 1 },
      { id: "PD-4", upstream: "LS-FRA", downstream: "PV-DC-1", type: "telecom", group: "uplink", weight: 1 },
    ],
  };
}

export function withPrivate(n: Network, tenant: string | null): Network {
  if (!tenant) return n;
  const p = privateAssets(tenant);
  return { ...n, assets: [...n.assets, ...p.assets], dependencies: [...n.dependencies, ...p.dependencies] };
}

export const isLink = (a: Asset) => a.type === "submarine_cable" || a.type === "terrestrial_link";
