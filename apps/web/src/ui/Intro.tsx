"use client";
// The public story: four chapters scrolled over the live map. Each chapter reveals a layer; the numbers are counted from the data.
import { useEffect, useMemo, useRef } from "react";
import { dependents, model } from "@nexus/domain";
import { addFailure, get, runScenario, send, useApp } from "../store.ts";
import { introScroll } from "../scene/Scene.tsx";
import { n } from "./fmt.ts";

export default function Intro() {
  const ref = useRef<HTMLDivElement>(null);
  const net = useApp((s) => s.network);
  const analysis = useApp((s) => s.analysis);
  const view = useApp((s) => s.view);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onScroll = () => {
      const secs = [...el.querySelectorAll<HTMLElement>("[data-chapter]")];
      const midY = el.scrollTop + el.clientHeight * 0.5;
      let f = 0;
      secs.forEach((s, i) => { if (midY >= s.offsetTop) f = Math.min(3, i + Math.min(1, (midY - s.offsetTop) / s.offsetHeight)); });
      introScroll.f = Math.max(0, f - 0.5);
      const ch = Math.min(3, Math.round(introScroll.f));
      if (get().view !== `intro${ch}`) send({ type: "CHAPTER", n: ch });
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    onScroll();
    return () => el.removeEventListener("scroll", onScroll);
  }, []);
  const count = (t: string) => n(net?.assets.filter((a) => a.type === t).length ?? 0);
  const capacity = net ? net.assets.filter((a) => a.type === "submarine_cable").reduce((s, a) => s + (a.capacityTbps ?? 0), 0) : 0;
  const reach = useMemo(() => (net ? dependents(model(net), "SUB-BUD-A").length : 0), [net]);
  const go = (k: number) => ref.current?.querySelectorAll<HTMLElement>("[data-chapter]")[k]?.scrollIntoView({ behavior: get().reduced ? "auto" : "smooth" });
  const demo = async () => { addFailure("NX-14", 0); await runScenario(); };
  return (
    <div className="intro" ref={ref} aria-label="Introduction" hidden={!view.startsWith("intro")}>
      <section data-chapter="0" className="chapter">
        <p className="kicker">NEXUS · infrastructure dependency map</p>
        <h1>The internet has a physical body.</h1>
        <p>Cables on the sea floor, the stations where they land, the substations that power them, the plants and pipelines behind those. Scroll to reveal a synthetic version of it, layer by layer.</p>
        <p className="badge-line"><span className="badge">SYNTHETIC NETWORK</span> Real coastal cities, invented assets: no route, capacity or owner here is real.</p>
        <button className="ghost" onClick={() => go(1)}>Start</button>
      </section>
      <section data-chapter="1" className="chapter">
        <h2>Power comes first.</h2>
        <p>{count("power_plant")} power plants, {count("substation")} substations and {count("pipeline")} fuel pipelines. Every landing station and data centre needs one of them; some have two.</p>
        <p className="legend"><span>◆ substation</span> <span>▲ power plant</span> <span className="pipe">┅ pipeline</span></p>
      </section>
      <section data-chapter="2" className="chapter">
        <h2>Then the light.</h2>
        <p>{count("submarine_cable")} submarine cables ({n(capacity)} Tbps each way in total) and {count("terrestrial_link")} land links join {count("landing_station")} landing stations. The moving dots are traffic: more dots, more terabits.</p>
        <p className="legend"><span className="sw cable" /> normal <span className="sw reserve" /> running in its reserve (over 80%) <span className="sw full" /> full</p>
      </section>
      <section data-chapter="3" className="chapter">
        <h2>And everything depends on everything.</h2>
        <p>{count("data_center")} data centres and {count("port")} ports hang off those stations and substations, joined by {n(net?.dependencies.length ?? 0)} dependencies. Some are hidden single points of failure: Bude's one substation feeds {reach} things, including two transatlantic cables.</p>
        {analysis ? <p>Over {n(analysis.monteCarlo.years)} simulated years of random failures, this network loses or delays about <b>{n(analysis.monteCarlo.meanTbpsH)} terabit-hours</b> of traffic a year.</p> : null}
        <div className="cta">
          <button className="primary" onClick={() => send({ type: "ENTER" })}>Open the resilience sandbox</button>
          <button className="ghost" onClick={demo}>Cut the Red Sea cable</button>
        </div>
      </section>
    </div>
  );
}
