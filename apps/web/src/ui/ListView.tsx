"use client";
// Text-and-table alternative to the map: every asset, its state at the scrubbed hour, link loads and the event log.
import { useMemo, useState } from "react";
import { isLink } from "@nexus/domain";
import { select, stageAt, useApp } from "../store.ts";
import { SHAPE, TYPE_LABEL, hour, n, pct, utilText } from "./fmt.ts";

export default function ListView() {
  const net = useApp((s) => s.network);
  const st = useApp((s) => stageAt(s.scenario.result, s.simHour) ?? s.baseline);
  const r = useApp((s) => s.scenario.result);
  const h = useApp((s) => s.simHour);
  const webgl = useApp((s) => s.webgl);
  const [q, setQ] = useState("");
  const [type, setType] = useState("submarine_cable");
  const rows = useMemo(() => (net?.assets ?? []).filter((a) => (!type || a.type === type) && (!q || a.name.toLowerCase().includes(q.toLowerCase()) || a.id.toLowerCase().includes(q.toLowerCase()))), [net, q, type]);
  if (!net || !st) return null;
  const state = (id: string) => (st.down.includes(id) ? "down" : st.backup.includes(id) ? "on generators" : "up");
  return (
    <main className="listview" aria-label="List view">
      {webgl !== "ok" ? <p className="banner warn" role="status">{webgl === "lost" ? "The GPU context was lost. The map comes back when the browser restores it; everything is available here meanwhile." : "This browser has no WebGL, so the sandbox runs as tables."}</p> : null}
      <p>{r ? `Scenario at ${hour(h)}: ${st.down.length} assets down, ${st.backup.length} on generators, ${n(st.unservedTbps)} Tbps unserved.` : "Baseline: no failures."} {n(net.assets.length)} assets, {n(net.dependencies.length)} dependencies (synthetic).</p>
      <div className="row">
        <label>Type <select value={type} onChange={(e) => setType(e.target.value)}><option value="">all</option>{Object.entries(TYPE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
        <label>Filter <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="name or id" /></label>
      </div>
      <div className="table-wrap">
        <table>
          <caption>{n(rows.length)} assets</caption>
          <thead><tr><th scope="col">Id</th><th scope="col">Name</th><th scope="col">Type</th><th scope="col">State</th><th scope="col" className="num">Capacity</th><th scope="col" className="num">Load</th><th scope="col" /></tr></thead>
          <tbody>{rows.slice(0, 200).map((a) => { const L = st.links[a.id]; return (
            <tr key={a.id}><td>{a.id}</td><td>{a.name}</td><td>{SHAPE[a.type]} {TYPE_LABEL[a.type]}</td><td>{state(a.id)}</td><td className="num">{a.capacityTbps ? n(a.capacityTbps) : "—"}</td><td className="num">{L ? `${pct(L.util)} ${utilText(L.util)}` : isLink(a) ? "—" : ""}</td><td><button onClick={() => select(a.id)}>Inspect</button></td></tr>); })}</tbody>
        </table>
      </div>
      {r ? (
        <>
          <h2>Events</h2>
          <div className="table-wrap"><table><caption>{r.events.length} events over 48 hours</caption><thead><tr><th scope="col">Time</th><th scope="col">Asset</th><th scope="col">What</th><th scope="col">Cause</th></tr></thead>
            <tbody>{r.events.map((e, i) => <tr key={i}><td>{hour(e.t)}</td><td>{e.asset}</td><td>{e.kind.replace("_", " ")}</td><td>{e.cause ?? "—"}</td></tr>)}</tbody></table></div>
        </>
      ) : null}
    </main>
  );
}
