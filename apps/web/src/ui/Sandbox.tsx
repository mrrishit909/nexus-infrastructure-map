"use client";
// The resilience workspace: layers and the scenario builder (left), the inspector or scenario results (right), the 48-hour
// scenario clock (bottom), the resilience report, engine status and notices.
import { useMemo, useState } from "react";
import { dependents, model, isLink } from "@nexus/domain";
import { addFailure, buildReport, crashEngine, escalate, get, nameOf, provider, removeFailure, runScenario, select, send, set, setPrivate, setSeed, stageAt, useApp, type Layers } from "../store.ts";
import { scrub } from "../runtime.ts";
import { SHAPE, TYPE_LABEL, hour, ms, n, pct, stateText, tbps, utilText } from "./fmt.ts";

export function TopBar() {
  const list = useApp((x) => x.listView), reduced = useApp((x) => x.reduced), paused = useApp((x) => x.motionPaused), hud = useApp((x) => x.hud), priv = useApp((x) => x.privateLayer);
  const [ops, setOps] = useState(false);
  return (
    <header className="topbar">
      <div className="brand"><b>NEXUS</b><span className="badge" title="Real coastal cities, invented assets">SYNTHETIC NETWORK</span></div>
      <EngineStatus />
      <nav aria-label="View controls">
        <button onClick={() => set({ palette: true })} aria-keyshortcuts="Control+K Meta+K">Search <kbd>⌘K</kbd></button>
        <button aria-pressed={list} onClick={() => set({ listView: !list })} aria-keyshortcuts="L">List view</button>
        <button aria-pressed={reduced} onClick={() => set({ reduced: !reduced })} aria-keyshortcuts="M">Reduced motion</button>
        <button aria-pressed={paused} onClick={() => set({ motionPaused: !paused, playing: false })}>{paused ? "Resume motion" : "Pause motion"}</button>
        <button aria-pressed={hud} onClick={() => set({ hud: !hud })}>Telemetry</button>
        <button aria-pressed={priv} onClick={() => setPrivate(!priv)} title={provider.kind === "api" ? "Signs in with the tenant's token" : "Shows what the tenant's token would see"}>Tenant layer</button>
        <button onClick={() => set({ help: true })} aria-keyshortcuts="?">Keys</button>
        <div className="menu">
          <button aria-expanded={ops} onClick={() => setOps(!ops)}>Failure lab ▾</button>
          {ops ? (
            <div className="menu-pop" role="menu">
              <button role="menuitem" onClick={() => { setOps(false); crashEngine(); }}>Crash the simulation engine</button>
              <button role="menuitem" onClick={() => { setOps(false); document.querySelector<HTMLCanvasElement>(".globe canvas")?.getContext("webgl2")?.getExtension("WEBGL_lose_context")?.loseContext(); }}>Lose the GPU context</button>
            </div>
          ) : null}
        </div>
      </nav>
    </header>
  );
}

function EngineStatus() {
  const e = useApp((s) => s.engine);
  const sc = useApp((s) => s.scenario.status);
  const text = e.status === "crashed" ? "▲ Engine crashed" : e.status === "replaying" ? "◆ Engine restarting" : sc === "running" ? "● Simulating…" : "● Engine ready";
  return <span className={`pill engine-${e.status}`} role="status">{text}</span>;
}

export function Banner() {
  const e = useApp((s) => s.engine);
  if (e.status === "ok") return null;
  return <div className="banner warn" role="alert"><b>Simulation engine {e.status === "crashed" ? "crashed" : "restarting"}</b> ({e.message}). The map keeps the last result; the scenario is replayed from its inputs and seed as soon as the engine is back.</div>;
}

const LAYER_LABELS: [keyof Layers, string][] = [["power", "◆ Power: plants, substations, pipelines"], ["telecom", "━ Telecom: cables, land links, landing stations"], ["facilities", "■ Data centres and ports"], ["dependencies", "⌒ Dependency arcs of the selection"]];

export function LeftPanel() {
  const layers = useApp((s) => s.layers);
  const sc = useApp((s) => s.scenario);
  const sel = useApp((s) => s.selected);
  const selAsset = useApp((s) => (s.selected ? s.byId.get(s.selected) ?? null : null));
  return (
    <aside className="panel left" aria-label="Layers and scenario">
      <h2>Layers</h2>
      <div className="layers" role="group" aria-label="Layers">
        {LAYER_LABELS.map(([k, label]) => <label key={k}><input type="checkbox" checked={layers[k]} onChange={(e) => set((s) => ({ layers: { ...s.layers, [k]: e.target.checked } }))} /> {label}</label>)}
      </div>
      <h2>Scenario <small>simulation only</small></h2>
      <div className="row">
        <button className="primary" disabled={!selAsset || sc.failures.some((f) => f.asset === sel)} onClick={() => sel && addFailure(sel, 0)}>{selAsset ? `${isLink(selAsset) ? "Cut" : "Fail"} ${selAsset.id}` : "Select an asset to fail"}</button>
      </div>
      {sc.failures.length ? (
        <ol className="failures">
          {sc.failures.map((f) => (
            <li key={f.asset}><span>{SHAPE[get().byId.get(f.asset)?.type ?? ""]} <b>{f.asset}</b> at {hour(f.start)}, repaired at {hour(f.end)}</span><button aria-label={`Remove ${f.asset}`} onClick={() => removeFailure(f.asset)}>×</button></li>
          ))}
        </ol>
      ) : <p className="muted small">No failures yet. Pick a cable on the map or in search, then cut it.</p>}
      <div className="row">
        <button disabled={!sc.failures.length || sc.status === "running"} onClick={() => runScenario()}>Run 48 hours</button>
        <button disabled={!sc.result || sc.status === "running"} onClick={() => escalate()} title="Adds the single-feed substation whose loss hurts most">Escalate</button>
        <button disabled={!sc.result} onClick={() => buildReport()}>Resilience report</button>
      </div>
      <label className="small">Seed <input type="number" min={1} value={sc.seed} onChange={(e) => setSeed(Math.max(1, +e.target.value || 1))} style={{ width: 70 }} /> <span className="muted">decides which generators fail to start (3% each)</span></label>
      {sc.escalation ? <p className="note small">Escalation: {sc.escalation.why}.</p> : null}
      {sc.status === "error" ? <p role="alert">Scenario failed: {sc.error}</p> : null}
      <Events />
    </aside>
  );
}

function Events() {
  const r = useApp((s) => s.scenario.result);
  const h = useApp((s) => s.simHour);
  if (!r) return null;
  const shown = r.events.filter((e) => e.t <= h + 1e-9);
  const label = { failed: "failed", on_backup: "on generators", backup_exhausted: "generators exhausted", restored: "restored", lost_supply: "lost supply" } as const;
  return (
    <>
      <h3>Events <small>{shown.length} of {r.events.length} by {hour(h)}</small></h3>
      <ol className="events" aria-live="polite">
        {shown.slice(-14).reverse().map((e, i) => (
          <li key={i} className={`ev-${e.kind}`}><button onClick={() => select(e.asset)}><span className="t">{hour(e.t)}</span> {e.asset} {label[e.kind]}{e.cause ? <i> ← {e.cause}</i> : null}</button></li>
        ))}
      </ol>
    </>
  );
}

export function Inspector() {
  const view = useApp((s) => s.view);
  const sel = useApp((s) => (s.selected ? s.byId.get(s.selected) ?? null : null));
  const r = useApp((s) => s.scenario.result);
  return (
    <aside className="panel right" aria-label="Inspector">
      {view === "report" ? <Report /> : r && view === "scenario" ? <ScenarioResults /> : null}
      {sel && view !== "report" ? <AssetCard /> : null}
      {!sel && !r && view !== "report" ? (
        <section>
          <h2>Resilience sandbox</h2>
          <p>Click a cable or facility (or search with <kbd>⌘K</kbd>) to see what it depends on and what depends on it. Cut it, run 48 hours, and watch traffic reroute.</p>
          <p className="legend"><span className="sw cable" /> normal <span className="sw reserve" /> in reserve (&gt;80%) <span className="sw full" /> full <span className="sw down" /> down (dashed)</p>
        </section>
      ) : null}
    </aside>
  );
}

function AssetCard() {
  const a = useApp((s) => s.byId.get(s.selected!)!);
  const net = useApp((s) => s.network!);
  const crit = useApp((s) => s.analysis?.criticality.findIndex((c) => c.id === s.selected) ?? -1);
  const h = useApp((s) => s.simHour);
  const st = useApp((s) => stageAt(s.scenario.result, s.simHour) ?? s.baseline);
  const base = useApp((s) => s.baseline);
  const m = useMemo(() => model(net), [net]);
  const reach = useMemo(() => dependents(m, a.id), [m, a.id]);
  const ups = net.dependencies.filter((d) => d.downstream === a.id), downs = net.dependencies.filter((d) => d.upstream === a.id);
  const state = st?.down.includes(a.id) ? "down" : st?.backup.includes(a.id) ? "backup" : "up";
  const L = st?.links[a.id], B = base?.links[a.id];
  return (
    <section aria-label={`Asset ${a.name}`}>
      <p className={`state st-${state}`}>{SHAPE[a.type]} {TYPE_LABEL[a.type]} · {stateText[state]}{st !== base ? ` at ${hour(h)}` : ""}</p>
      <h2>{a.name}</h2>
      <dl className="kv">
        <dt>Owner</dt><dd>{a.owner}{a.tenant ? " (private layer)" : ""}</dd>
        {a.capacityTbps ? <><dt>Capacity</dt><dd>{tbps(a.capacityTbps)} each way · {n(a.lengthKm ?? 0)} km · {a.latencyMs} ms</dd></> : null}
        {L ? <><dt>Load now</dt><dd>{pct(L.util)} ({utilText(L.util)}){B && st !== base ? `, baseline ${pct(B.util)}` : ""}</dd></> : a.capacityTbps && state === "down" ? <><dt>Load now</dt><dd>none: the link is down</dd></> : null}
        <dt>Failure rate</dt><dd>{a.annualFailureRate} a year, repair ~{Math.round(a.repairHours)} h</dd>
        {a.backupHours ? <><dt>Generators</dt><dd>{a.backupHours} h of fuel</dd></> : null}
        {crit >= 0 ? <><dt>Criticality</dt><dd>#{crit + 1} of the network</dd></> : null}
        <dt>Depends on</dt><dd>{ups.length ? ups.map((d) => <button key={d.id} className="link" onClick={() => select(d.upstream)}>{d.upstream}</button>) : "nothing modelled"}</dd>
        <dt>Feeds</dt><dd>{downs.length} directly, {reach.length} in all</dd>
      </dl>
      {downs.length ? <ul className="mini">{downs.slice(0, 8).map((d) => <li key={d.id}><button onClick={() => select(d.downstream)}>{d.type} → {nameOf(d.downstream)}</button></li>)}</ul> : null}
      <button className="ghost" onClick={() => select(null)}>Clear selection</button>
    </section>
  );
}

function Bars({ rows, max, unit }: { rows: { label: string; a: number; b: number }[]; max: number; unit: string }) {
  return (
    <svg className="bars" viewBox={`0 0 300 ${rows.length * 22 + 4}`} role="img" aria-label={rows.map((r) => `${r.label}: ${Math.round(r.a)} before, ${Math.round(r.b)} now ${unit}`).join("; ")}>
      {rows.map((r, i) => (
        <g key={r.label} transform={`translate(0 ${i * 22})`}>
          <text x={0} y={13} className="bl">{r.label}</text>
          <rect x={120} y={3} width={(170 * r.a) / max} height={7} className="before" />
          <rect x={120} y={11} width={(170 * r.b) / max} height={7} className="after" />
        </g>
      ))}
    </svg>
  );
}

function ScenarioResults() {
  const r = useApp((s) => s.scenario.result!);
  const st = useApp((s) => stageAt(s.scenario.result, s.simHour)!);
  const base = useApp((s) => s.baseline!);
  const h = useApp((s) => s.simHour);
  const worst = r.stages.reduce((a, b) => (b.degradedTbps > a.degradedTbps ? b : a));
  const shifts = st.demands.map((d) => ({ d, b: base.demands.find((x) => x.id === d.id)! })).filter(({ d, b }) => d.unservedTbps > 0.05 || (d.latencyMs ?? 0) - (b.latencyMs ?? 0) > 1)
    .sort((x, y) => (y.d.unservedTbps - x.d.unservedTbps) || ((y.d.latencyMs ?? 999) - (y.b.latencyMs ?? 0)) - ((x.d.latencyMs ?? 999) - (x.b.latencyMs ?? 0))).slice(0, 7);
  // corridor capacity before/after: capacity of the links that are up, grouped by the link's region
  const net = get().network!;
  const corridors = useMemo(() => {
    const g = new Map<string, { label: string; a: number; b: number }>(); // ponytail: grouped by the link's first-end region, a corridor model if it matters
    for (const l of net.assets.filter(isLink)) {
      const k = l.region.replace("_", " ");
      const row = g.get(k) ?? { label: k, a: 0, b: 0 };
      row.a += l.capacityTbps!; if (!st.down.includes(l.id)) row.b += l.capacityTbps!;
      g.set(k, row);
    }
    return [...g.values()].filter((x) => x.a !== x.b || x.label === "europe").sort((x, y) => y.a - x.a);
  }, [net, st]);
  return (
    <section aria-label="Scenario results">
      <h2>At {hour(h)} <small>worst state at {hour(worst.t)}</small></h2>
      <dl className="kv big">
        <dt>Traffic served</dt><dd>{pct(1 - st.unservedTbps / base.demands.reduce((s, d) => s + d.tbps, 0))} ({tbps(st.unservedTbps)} unserved)</dd>
        <dt>Degraded traffic</dt><dd>{tbps(st.degradedTbps)} now · {n(r.degradedTbpsH)} Tbps-h over 48 h</dd>
        <dt>Assets down</dt><dd>{st.down.length} · on generators {st.backup.length} · data centres down {st.dcDown}</dd>
        <dt>Links in reserve</dt><dd>{st.hot.length ? st.hot.slice(0, 6).map((x) => <button key={x.id} className="link" onClick={() => select(x.id)}>{x.id} {pct(x.util)}</button>) : "none above 80%"}</dd>
        <dt>Shortest-path routing</dt><dd>{st.overloadedNaive.length ? <>would overload {st.overloadedNaive.length} links, up to {pct(st.overloadedNaive[0].util)}</> : "no overload"}</dd>
      </dl>
      <h3>Rerouted demands</h3>
      {shifts.length ? (
        <table className="small">
          <thead><tr><th scope="col">Demand</th><th scope="col" className="num">Latency</th><th scope="col" className="num">Unserved</th></tr></thead>
          <tbody>{shifts.map(({ d, b }) => <tr key={d.id}><td>{d.label}</td><td className="num">{ms(b.latencyMs)} → {ms(d.latencyMs)}</td><td className="num">{d.unservedTbps > 0.05 ? tbps(d.unservedTbps) : "—"}</td></tr>)}</tbody>
        </table>
      ) : <p className="muted small">Nothing rerouted at this hour.</p>}
      <h3>Capacity by region, before and now</h3>
      <Bars rows={corridors} max={Math.max(...corridors.map((c) => c.a))} unit="Tbps" />
      <p className="legend small"><span className="sw before" /> baseline <span className="sw after" /> now · engine {Math.round(r.ms)} ms · digest {r.hash}</p>
    </section>
  );
}

function Report() {
  const rep = useApp((s) => s.report);
  const a = useApp((s) => s.analysis!);
  const r = useApp((s) => s.scenario.result);
  if (rep.status === "running") return <div role="status"><h2>Resilience report</h2><p>Testing remediation: {rep.stage}</p><progress max={1} value={rep.fraction ?? 0} /></div>;
  if (rep.status !== "done" || !rep.options) return <p>{rep.error ?? "Run a scenario first."}</p>;
  const annual = new Map(a.remedies.options.map((o) => [o.id, o]));
  const rows = rep.options.map((o) => ({ ...o, ann: annual.get(o.id)! })).sort((x, y) => y.ann.perMillion - x.ann.perMillion);
  // the cheapest option that does as much for this scenario as the best one: often a local fix worth little in a normal year
  const bestScen = Math.max(...rows.map((o) => o.scenarioReduction));
  const forScenario = rows.filter((o) => o.scenarioReduction >= bestScen - 1).sort((x, y) => x.costM - y.costM)[0];
  const exportJson = () => {
    const blob = new Blob([JSON.stringify({ generated: new Date().toISOString(), synthetic: true, scenario: r && { failures: r.failures, seed: r.seed, degradedTbpsH: r.degradedTbpsH, digest: r.hash }, remediation: rows, annual: a.monteCarlo, criticality: a.criticality.slice(0, 10), cuts: a.cuts }, null, 1)], { type: "application/json" });
    const u = URL.createObjectURL(blob), link = document.createElement("a");
    link.href = u; link.download = "nexus-resilience-report.json"; link.click(); URL.revokeObjectURL(u);
  };
  return (
    <section aria-label="Resilience report" className="report">
      <h2>Resilience report <small>synthetic network</small></h2>
      <p>This scenario degrades <b>{n(rep.baseTbpsH ?? 0)} Tbps-h</b> in 48 hours. A normal year degrades {n(a.monteCarlo.meanTbpsH)} Tbps-h (90% interval {n(a.monteCarlo.ci90[0])}–{n(a.monteCarlo.ci90[1])}, {n(a.monteCarlo.years)} simulated years).</p>
      <h3>Top remediation options <small>ranked by yearly benefit per $M</small></h3>
      <ol className="remedies">
        {rows.slice(0, 3).map((o) => (
          <li key={o.id}><b>{o.title}</b> · ${o.costM}M<br /><span className="small">a year: {n(o.ann.annualReduction)} Tbps-h less (90%: {n(o.ann.annualReductionCi90[0])}–{n(o.ann.annualReductionCi90[1])}), {n(o.ann.perMillion, 1)} per $M · this scenario: {o.scenarioReduction >= 0 ? `${n(o.scenarioReduction)} less` : `${n(-o.scenarioReduction)} more`}</span></li>
        ))}
      </ol>
      {forScenario && forScenario.id !== rows[0].id ? <p className="note small">For this scenario alone the cheapest full fix is “{forScenario.title}” (${forScenario.costM}M, {n(forScenario.scenarioReduction)} Tbps-h less), but it is worth only {n(forScenario.ann.annualReduction)} Tbps-h in a typical year.</p> : null}
      <details><summary>All {rows.length} options</summary>
        <table className="small"><thead><tr><th scope="col">Option</th><th scope="col" className="num">$M</th><th scope="col" className="num">Year</th><th scope="col" className="num">Scenario</th></tr></thead>
          <tbody>{rows.map((o) => <tr key={o.id}><td>{o.title}</td><td className="num">{o.costM}</td><td className="num">{n(o.ann.annualReduction)}</td><td className="num">{n(o.scenarioReduction)}</td></tr>)}</tbody></table>
      </details>
      <h3>Most critical assets <small>failure rate × impact</small></h3>
      <ol className="mini">{a.criticality.slice(0, 5).map((c) => <li key={c.id}><button onClick={() => select(c.id)}>{c.name}: {c.probability}/yr × {n(c.impactTbpsH)} Tbps-h, {c.redundancy === null ? "—" : c.redundancy} alternative{c.redundancy === 1 ? "" : "s"}</button></li>)}</ol>
      <h3>Minimum cuts between regions</h3>
      <ul className="mini">{a.cuts.slice(0, 4).map((c) => <li key={c.label}>{c.label}: {n(c.capacityTbps)} Tbps across {c.links.length} links ({c.links.join(", ")}), demand {n(c.demandTbps)}</li>)}</ul>
      <div className="row"><button onClick={() => window.print()}>Print / save as PDF</button><button onClick={exportJson}>Export JSON</button><button className="ghost" onClick={() => send({ type: "BACK" })}>Back to scenario</button></div>
      <p className="muted small">Live: scenario figures from the engine ({rep.ms} ms). Yearly figures from the Monte Carlo shipped with the data ({n(a.remedies.base.annual.years)} paired years per option).</p>
    </section>
  );
}

export function Timeline() {
  const r = useApp((s) => s.scenario.result);
  const h = useApp((s) => s.simHour);
  const playing = useApp((s) => s.playing);
  const speed = useApp((s) => s.speed);
  if (!r) return null;
  const x = (t: number) => (t / 48) * 100;
  return (
    <footer className="timeline" aria-label="Scenario time">
      <div className="transport">
        <button onClick={() => { if (h >= 48) scrub(0); set({ playing: !playing, motionPaused: false }); }} aria-keyshortcuts="Space">{playing ? "Pause" : "Play"}</button>
        <label>Speed <select value={speed} onChange={(e) => set({ speed: +e.target.value })}>{[0.5, 1, 2, 4, 8].map((v) => <option key={v} value={v}>{v} h/s</option>)}</select></label>
        <output className="clock">{hour(h)} after the first failure</output>
      </div>
      <div className="track">
        <svg viewBox="0 0 100 30" preserveAspectRatio="none" aria-hidden>
          {r.stages.map((s, i) => { const end = i + 1 < r.stages.length ? r.stages[i + 1].t : 48; const maxD = Math.max(1, ...r.stages.map((x) => x.degradedTbps)); return <rect key={i} x={x(s.t)} width={x(end) - x(s.t)} y={30 - (s.degradedTbps / maxD) * 22} height={(s.degradedTbps / maxD) * 22} className="deg" />; })}
          {r.events.map((e, i) => <line key={i} x1={x(e.t)} x2={x(e.t)} y1={0} y2={6} className={`evt ev-${e.kind}`} />)}
          <line x1={x(h)} x2={x(h)} y1={0} y2={30} className="cursor" />
        </svg>
        <input type="range" min={0} max={48} step={0.25} value={h} aria-label="Scenario hour" aria-valuetext={hour(h)} onChange={(e) => scrub(+e.target.value)} />
        <div className="hours" aria-hidden>{[0, 6, 12, 18, 24, 30, 36, 42, 48].map((t) => <span key={t} style={{ left: `${x(t)}%` }}>{t}h</span>)}</div>
      </div>
      <p className="tl-legend">Area: degraded traffic. Ticks: events. Drag or use ← → to move through the 48 hours.</p>
    </footer>
  );
}

export function Notices() {
  const notices = useApp((s) => s.notices);
  if (!notices.length) return null;
  return <div className="notices" role="log" aria-label="Notifications">{notices.slice(0, 3).map((x) => <div key={x.id} className={`notice ${x.kind}`}>{x.text}</div>)}</div>;
}
