"use client";
// Command palette and keyboard help. Native <dialog> for focus trapping and Escape.
import { useEffect, useMemo, useRef, useState } from "react";
import { addFailure, buildReport, escalate, get, runScenario, select, set, useApp } from "../store.ts";
import { SHAPE, TYPE_LABEL } from "./fmt.ts";

function useDialog(open: boolean, onClose: () => void) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
    const c = () => onClose();
    d.addEventListener("close", c);
    return () => d.removeEventListener("close", c);
  }, [open, onClose]);
  return ref;
}

export function Palette() {
  const open = useApp((s) => s.palette);
  const close = useMemo(() => () => set({ palette: false }), []);
  const ref = useDialog(open, close);
  const [q, setQ] = useState("");
  const [k, setK] = useState(0);
  const net = useApp((s) => s.network);
  const items = useMemo(() => {
    const t = q.trim().toLowerCase();
    const actions = [
      { label: "Cut the selected asset", run: () => { const s = get().selected; if (s) addFailure(s, 0); } },
      { label: "Run the scenario (48 h)", run: () => runScenario() },
      { label: "Escalate: worst next substation failure", run: () => escalate() },
      { label: "Resilience report", run: () => buildReport() },
      { label: "Toggle list view", run: () => set((s) => ({ listView: !s.listView })) },
      { label: "Toggle reduced motion", run: () => set((s) => ({ reduced: !s.reduced })) },
    ].filter((a) => !t || a.label.toLowerCase().includes(t));
    const assets = t.length < 2 || !net ? [] : net.assets.filter((a) => a.name.toLowerCase().includes(t) || a.id.toLowerCase().includes(t)).slice(0, 10)
      .map((a) => ({ label: `${SHAPE[a.type]} ${a.name} · ${TYPE_LABEL[a.type]}`, run: () => select(a.id) }));
    return [...assets, ...actions];
  }, [q, net]);
  // close, then move focus out of the dialog so the next keyboard shortcut reaches the app
  const run = (i: number) => { (document.activeElement as HTMLElement | null)?.blur(); items[i]?.run(); set({ palette: false }); setQ(""); };
  return (
    <dialog ref={ref} className="dialog palette" aria-label="Command palette">
      <input autoFocus placeholder="Search assets by name or id (NX-14, Bude…), or actions" value={q} role="combobox" aria-expanded aria-controls="palette-list" aria-activedescendant={`pi-${k}`}
        onChange={(e) => { setQ(e.target.value); setK(0); }}
        onKeyDown={(e) => { if (e.key === "ArrowDown") { e.preventDefault(); setK(Math.min(items.length - 1, k + 1)); } if (e.key === "ArrowUp") { e.preventDefault(); setK(Math.max(0, k - 1)); } if (e.key === "Enter") { e.preventDefault(); run(k); } }} />
      <ul id="palette-list" role="listbox">{items.map((it, i) => <li key={i} id={`pi-${i}`} role="option" aria-selected={i === k}><button onClick={() => run(i)}>{it.label}</button></li>)}</ul>
    </dialog>
  );
}

export function Help() {
  const open = useApp((s) => s.help);
  const close = useMemo(() => () => set({ help: false }), []);
  const ref = useDialog(open, close);
  const keys = [["⌘K / Ctrl K / /", "search assets and actions"], ["C", "cut / fail the selected asset"], ["R", "run the scenario"], ["E", "escalate"], ["Space", "play / pause scenario time"], ["← →", "move 1 hour (Shift: 6 hours)"], ["L", "list view"], ["M", "reduced motion"], ["P", "pause all motion"], ["Esc", "back / clear selection"], ["Alt + arrows, Alt + = / -", "turn and zoom the globe"]];
  return (
    <dialog ref={ref} className="dialog" aria-labelledby="help-title">
      <h2 id="help-title">Keyboard</h2>
      <table><tbody>{keys.map(([a, b]) => <tr key={a}><th scope="row"><kbd>{a}</kbd></th><td>{b}</td></tr>)}</tbody></table>
      <button onClick={close}>Close</button>
    </dialog>
  );
}
