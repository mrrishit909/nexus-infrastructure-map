// Deep links: the scenario (failures and seed), the scrubbed hour, the selection and the open view live in the query string.
export interface LinkState { fail?: { asset: string; start: number }[]; seed?: number; t?: number; sel?: string; view?: "report" | "list"; rm?: boolean; enter?: boolean; tenant?: boolean }

const ID = /^[A-Z0-9-]{3,24}$/;

export function readLink(search: string): LinkState {
  const q = new URLSearchParams(search);
  const s: LinkState = {};
  const f = q.get("fail");
  if (f) {
    const fail = f.split(",").map((x) => { const [asset, at] = x.split("@"); return { asset, start: at ? Number(at) : 0 }; }).filter((x) => ID.test(x.asset) && Number.isFinite(x.start) && x.start >= 0 && x.start <= 48);
    if (fail.length) s.fail = fail.slice(0, 8);
  }
  const seed = Number(q.get("seed"));
  if (Number.isInteger(seed) && seed > 0) s.seed = seed;
  const t = Number(q.get("t"));
  if (q.has("t") && Number.isFinite(t) && t >= 0 && t <= 48) s.t = t;
  const sel = q.get("sel");
  if (sel && ID.test(sel)) s.sel = sel;
  const v = q.get("view");
  if (v === "report" || v === "list") s.view = v;
  if (q.get("rm") === "1") s.rm = true;
  if (q.get("enter") === "1") s.enter = true;
  if (q.get("tenant") === "1") s.tenant = true;
  return s;
}

export function writeLink(s: LinkState): string {
  const q = new URLSearchParams();
  if (s.fail?.length) q.set("fail", s.fail.map((f) => (f.start ? `${f.asset}@${f.start}` : f.asset)).join(","));
  if (s.seed && s.seed !== 1) q.set("seed", String(s.seed));
  if (s.t !== undefined) q.set("t", String(Math.round(s.t * 10) / 10));
  if (s.sel) q.set("sel", s.sel);
  if (s.view) q.set("view", s.view);
  if (s.rm) q.set("rm", "1");
  if (s.tenant) q.set("tenant", "1");
  const str = q.toString();
  return str ? `?${str.replace(/%40/g, "@").replace(/%2C/g, ",")}` : "";
}
