"use client";
import dynamic from "next/dynamic";
import { useEffect, useRef } from "react";
import { prefersReducedMotion } from "@nexus/motion";
import { addFailure, buildReport, escalate, get, load, runScenario, select, send, set, setPrivate, setSeed, useApp } from "./store.ts";
import { readLink, writeLink } from "./url.ts";
import { isIntro } from "./journey.ts";
import { scrub, telemetry } from "./runtime.ts";
import Intro from "./ui/Intro.tsx";
import { Banner, Inspector, LeftPanel, Notices, Timeline, TopBar } from "./ui/Sandbox.tsx";
import { Help, Palette } from "./ui/Dialogs.tsx";
import ListView from "./ui/ListView.tsx";
import Hud from "./ui/Hud.tsx";

const Scene = dynamic(() => import("./scene/Scene.tsx"), { ssr: false });
const hasWebGL = () => { try { return !!document.createElement("canvas").getContext("webgl2"); } catch { return false; } };

function useKeyboard() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (["INPUT", "SELECT", "TEXTAREA"].includes(el?.tagName) || el?.closest?.("dialog")) return;
      const s = get();
      if ((e.key === "k" && (e.metaKey || e.ctrlKey)) || e.key === "/") { e.preventDefault(); set({ palette: true }); return; }
      if (isIntro(s.view) || e.altKey || e.metaKey || e.ctrlKey) return;
      switch (e.key) {
        case " ": if (s.scenario.result) { e.preventDefault(); set({ playing: !s.playing, motionPaused: false }); } break;
        case "ArrowRight": if (s.scenario.result) scrub(Math.min(48, s.simHour + (e.shiftKey ? 6 : 1))); break;
        case "ArrowLeft": if (s.scenario.result) scrub(Math.max(0, s.simHour - (e.shiftKey ? 6 : 1))); break;
        case "c": case "C": if (s.selected) addFailure(s.selected, 0); break;
        case "r": case "R": runScenario(); break;
        case "e": case "E": escalate(); break;
        case "l": case "L": set({ listView: !s.listView }); break;
        case "m": case "M": set({ reduced: !s.reduced }); break;
        case "p": case "P": set({ motionPaused: !s.motionPaused, playing: false }); break;
        case "?": set({ help: true }); break;
        case "Escape": if (s.view === "report") send({ type: "BACK" }); else if (s.selected) select(null); else send({ type: "CLEAR" }); break;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}

/** Restore the scenario from the URL once data is loaded, then keep the URL in step with the state. */
function useDeepLink() {
  const ready = useApp((s) => s.load.status === "ready");
  const done = useRef(false);
  useEffect(() => {
    if (!ready || done.current) return;
    done.current = true;
    (async () => {
      const l = readLink(location.search);
      if (l.rm) set({ reduced: true });
      if (l.view === "list") set({ listView: true });
      if (l.tenant) await setPrivate(true);
      if (l.seed) setSeed(l.seed);
      if (l.fail) {
        for (const f of l.fail) addFailure(f.asset, f.start);
        await runScenario({ autoplay: l.t === undefined });
        if (l.t !== undefined) scrub(l.t);
        if (l.view === "report") await buildReport();
      } else if (l.enter) send({ type: "ENTER" });
      if (l.sel) { select(l.sel); if (l.fail) send({ type: "RUN" }); }
    })();
    let last = "";
    setInterval(() => {
      const s = get();
      if (isIntro(s.view)) return;
      const link = writeLink({ fail: s.scenario.failures.map((f) => ({ asset: f.asset, start: f.start })), seed: s.scenario.seed, t: s.scenario.result && !s.playing ? s.simHour : undefined,
        sel: s.selected ?? undefined, view: s.view === "report" ? "report" : s.listView ? "list" : undefined, rm: s.reduced || undefined, tenant: s.privateLayer || undefined }) || "?enter=1";
      if (link !== last) { last = link; history.replaceState(null, "", link); }
    }, 400);
  }, [ready]);
}

export default function App() {
  const view = useApp((s) => s.view);
  const listView = useApp((s) => s.listView);
  const webgl = useApp((s) => s.webgl);
  const load_ = useApp((s) => s.load);
  const announce = useApp((s) => s.announce);
  const reduced = useApp((s) => s.reduced);
  const hasNet = useApp((s) => s.network !== null);
  useKeyboard();
  useDeepLink();
  useEffect(() => {
    const mq = matchMedia("(prefers-reduced-motion: reduce)");
    set({ reduced: prefersReducedMotion() || readLink(location.search).rm === true, webgl: hasWebGL() ? "ok" : "unsupported" });
    const onChange = () => set({ reduced: mq.matches });
    mq.addEventListener("change", onChange);
    telemetry.start();
    load();
    (window as unknown as { __nexus: unknown }).__nexus = { state: get, telemetry: () => telemetry.s }; // read-only handle for e2e and the recorder
    return () => mq.removeEventListener("change", onChange);
  }, []);
  useEffect(() => { document.documentElement.dataset.reduced = reduced ? "1" : "0"; }, [reduced]);
  const intro = isIntro(view);
  const show3d = !listView && webgl === "ok";
  return (
    <div className={`app view-${view} ${intro ? "is-intro" : "is-sandbox"}`}>
      <a className="skip" href="#main-panels">Skip to the panels</a>
      {webgl !== "unsupported" ? <div className="globe-wrap" aria-hidden={!show3d} style={{ visibility: show3d || intro ? "visible" : "hidden" }}><Scene /></div> : null}
      <div className="sr-only" role="status" aria-live="polite">{announce}</div>
      {load_.status === "error" ? <div className="banner warn" role="alert">Could not load the network: {load_.message}. <button onClick={() => load()}>Retry</button></div> : null}
      {load_.status === "loading" && !hasNet && !intro ? <div className="loading" role="status">Loading network…</div> : null}
      <Intro />
      {!intro ? (
        <>
          <TopBar />
          <Banner />
          <div id="main-panels" className="panels">
            {listView || webgl !== "ok" ? <ListView /> : null}
            <LeftPanel />
            <Inspector />
          </div>
          <Timeline />
          <Notices />
          <Hud />
        </>
      ) : null}
      <Palette />
      <Help />
    </div>
  );
}
