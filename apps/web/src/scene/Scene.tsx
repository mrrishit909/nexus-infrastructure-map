"use client";
// The map: a dark Earth with the infrastructure layers on it. Everything drawn here is a view of the store and the scenario stage
// at the scrubbed hour; the scene never decides anything.
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { Line2 } from "three/examples/jsm/lines/Line2.js";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import { LineGeometry } from "three/examples/jsm/lines/LineGeometry.js";
import { shortestAngle } from "@nexus/motion";
import { toVec, isLink, type Asset, type LatLon } from "@nexus/domain";
import { get, select, set, stageAt, useApp } from "../store.ts";
import { advance, clock, orchestrator, telemetry } from "../runtime.ts";
import { CHAPTER_LAYERS, isIntro, type View } from "../journey.ts";
import { POINT_KIND, STATE, darkEarthMaterial, facilityMaterial, rimMaterial } from "./materials.ts";
import type { StageLite } from "../worker/protocol.ts";

type Cam = [number, number, number]; // lat, lon, distance from centre (Earth radii)
const COLORS = { ok: new THREE.Color("#4fb3ff"), reserve: new THREE.Color("#ffb454"), full: new THREE.Color("#ff6b5a"), down: new THREE.Color("#59606b"), pipe: new THREE.Color("#c08457"), land: new THREE.Color("#7ea6c9") };

export const introScroll = { f: 0 };
const v3 = (p: LatLon, r: number) => new THREE.Vector3(...toVec(p, r));
const mid = (a: Asset): LatLon => a.at ?? a.path![Math.floor(a.path!.length / 2)];

/** What the scene shows right now: the scenario stage at the scrubbed hour, or the baseline. */
export function currentStage(): StageLite | null {
  const s = get();
  return stageAt(s.scenario.result, clock.hour) ?? s.baseline;
}
const layerOn = (a: Asset, view: View) => {
  const s = get();
  const L = isIntro(view) ? new Set(CHAPTER_LAYERS[view]) : new Set(Object.entries(s.layers).filter(([, v]) => v).map(([k]) => k));
  const group = a.type === "substation" || a.type === "power_plant" || a.type === "pipeline" ? "power" : isLink(a) || a.type === "landing_station" ? "telecom" : "facilities";
  return L.has(group);
};

function camTarget(view: View, chapterF: number): Cam {
  const s = get();
  if (isIntro(view)) {
    const C: Cam[] = [[18, 30, 4.2], [24, 20, 3.0], [18, 45, 2.7], [35, 10, 2.25]];
    const i = Math.floor(chapterF), f = chapterF - i, a = C[Math.min(3, i)], b = C[Math.min(3, i + 1)], w = f * f * (3 - 2 * f);
    return [a[0] + (b[0] - a[0]) * w, a[1] + (b[1] - a[1]) * w, a[2] + (b[2] - a[2]) * w];
  }
  const sel = s.selected ? s.byId.get(s.selected) : undefined;
  if (view === "focus" && sel) { const p = mid(sel); return [p.lat, p.lon, sel.at ? 1.45 : 1.9]; }
  if ((view === "scenario" || view === "report") && s.scenario.failures.length) {
    // frame the first failure, pulled back to show the region the traffic moves through
    const p = mid(s.byId.get(s.scenario.failures[0].asset)!);
    return [Math.max(-50, Math.min(60, p.lat)), p.lon, 2.6];
  }
  return [20, 25, 2.9];
}

function Stars() {
  const g = useMemo(() => {
    const n = 2400, pos = new Float32Array(n * 3);
    let seed = 3;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < n; i++) { const u = rnd() * 2 - 1, t = rnd() * 2 * Math.PI, r = Math.sqrt(1 - u * u), R = 60 + rnd() * 60; pos.set([R * r * Math.cos(t), R * u, R * r * Math.sin(t)], i * 3); }
    const geo = new THREE.BufferGeometry(); geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    return geo;
  }, []);
  return <points geometry={g}><pointsMaterial size={1.2} sizeAttenuation={false} color="#aab6cc" transparent opacity={0.6} depthWrite={false} /></points>;
}

function Earth() {
  const base = process.env.NEXT_PUBLIC_BASE_PATH ?? "";
  const low = typeof window !== "undefined" && window.innerWidth < 700;
  const mats = useMemo(() => {
    const L = new THREE.TextureLoader();
    const day = L.load(`${base}/textures/earth-day-2k.jpg`), night = L.load(`${base}/textures/earth-night-${low ? "1k" : "2k"}.jpg`);
    day.colorSpace = THREE.SRGBColorSpace; night.colorSpace = THREE.SRGBColorSpace;
    return { earth: darkEarthMaterial(day, night), rim: rimMaterial() };
  }, [base, low]);
  return (
    <group>
      <mesh material={mats.earth}><sphereGeometry args={[1, low ? 64 : 128, low ? 32 : 64]} /></mesh>
      <mesh material={mats.rim} scale={1.03}><sphereGeometry args={[1, 64, 32]} /></mesh>
    </group>
  );
}

/** Cables, land links and pipelines as fat lines; width by capacity, colour by state, a slow brightness rhythm by criticality. */
function Links() {
  const network = useApp((s) => s.network);
  const analysis = useApp((s) => s.analysis);
  const { size } = useThree();
  const items = useMemo(() => {
    if (!network) return [];
    const crit = new Map((analysis?.criticality ?? []).map((c, i) => [c.id, 1 - i / 25]));
    return network.assets.filter((a) => isLink(a) || a.type === "pipeline").map((a) => {
      const r = a.type === "submarine_cable" ? 1.004 : 1.002;
      const pts = a.path!.flatMap((p) => toVec(p, r));
      const geo = new LineGeometry(); geo.setPositions(pts);
      const mat = new LineMaterial({ color: a.type === "pipeline" ? COLORS.pipe : COLORS.ok, linewidth: a.capacityTbps ? 1 + Math.sqrt(a.capacityTbps / 40) : 1.6, transparent: true, opacity: 0.85, dashed: false, dashSize: 0.01, gapSize: 0.008, worldUnits: false });
      const line = new Line2(geo, mat); line.computeLineDistances();
      return { a, line, mat, crit: crit.get(a.id) ?? 0, phase: (a.id.charCodeAt(3) * 0.37) % 1 };
    });
  }, [network, analysis]);
  useFrame(({ clock: c }) => {
    const s = get(), st = currentStage();
    const down = new Set(st?.down ?? []);
    for (const it of items) {
      it.mat.resolution.set(size.width, size.height);
      const L = st?.links[it.a.id];
      const isDown = down.has(it.a.id);
      it.line.visible = layerOn(it.a, s.view);
      it.mat.dashed = isDown;
      const col = it.a.type === "pipeline" ? COLORS.pipe : isDown ? COLORS.down : !L ? COLORS.ok : L.util >= 0.999 ? COLORS.full : L.util > 0.81 ? COLORS.reserve : it.a.type === "terrestrial_link" ? COLORS.land : COLORS.ok;
      it.mat.color.copy(col);
      // criticality: a restrained rhythm, 0.1-0.6 Hz, only on links that matter; off with reduced motion or pause
      const f = 0.1 + 0.5 * it.crit, breathe = s.reduced || s.motionPaused || it.crit === 0 ? 0 : 0.18 * (0.5 + 0.5 * Math.sin(2 * Math.PI * (f * c.elapsedTime + it.phase)));
      it.mat.opacity = (isDown ? 0.55 : 0.85) - breathe;
    }
  });
  return <>{items.map((it) => <primitive key={it.a.id} object={it.line} />)}</>;
}

/** Traffic pulses: dots travel along each link in the direction of flow; how many there are shows the volume. */
function Pulses() {
  const network = useApp((s) => s.network);
  const links = useMemo(() => (network ? network.assets.filter(isLink).map((a) => {
    const pts = a.path!.map((p) => v3(p, a.type === "submarine_cable" ? 1.006 : 1.004));
    const cum = [0]; for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + pts[i].distanceTo(pts[i - 1]));
    return { a, pts, cum, len: cum.at(-1)! };
  }) : []), [network]);
  const MAX = 4000;
  const geo = useMemo(() => { const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(MAX * 3), 3)); g.setAttribute("color", new THREE.BufferAttribute(new Float32Array(MAX * 3), 3)); g.setDrawRange(0, 0); return g; }, []);
  const at = (l: (typeof links)[number], u: number, out: THREE.Vector3) => {
    const d = u * l.len;
    let i = 1; while (i < l.cum.length - 1 && l.cum[i] < d) i++;
    const f = (d - l.cum[i - 1]) / Math.max(1e-9, l.cum[i] - l.cum[i - 1]);
    return out.lerpVectors(l.pts[i - 1], l.pts[i], f);
  };
  const tmp = useMemo(() => new THREE.Vector3(), []);
  useFrame(({ clock: c }) => {
    const s = get(), st = currentStage();
    const pos = geo.getAttribute("position") as THREE.BufferAttribute, colA = geo.getAttribute("color") as THREE.BufferAttribute;
    let k = 0;
    if (st && s.view !== "intro0" && s.view !== "intro1") {
      const still = s.reduced || s.motionPaused;
      for (const l of links) {
        const L = st.links[l.a.id];
        if (!L || !layerOn(l.a, s.view)) continue;
        for (const [load, dir] of [[L.loadAB, 1], [L.loadBA, -1]] as const) {
          const n = Math.min(14, Math.ceil(load / 6));
          const col = L.util >= 0.999 ? COLORS.full : L.util > 0.81 ? COLORS.reserve : new THREE.Color("#bfe6ff");
          for (let j = 0; j < n && k < MAX; j++) {
            // visual speed is fixed (about 6 s per 10,000 km); it shows direction and volume, not the speed of light
            const speed = 0.06 / Math.max(0.15, l.len);
            let u = (j / n + (still ? 0 : c.elapsedTime * speed)) % 1;
            if (dir < 0) u = 1 - u;
            at(l, u, tmp);
            pos.setXYZ(k, tmp.x, tmp.y, tmp.z); colA.setXYZ(k, col.r, col.g, col.b); k++;
          }
        }
      }
    }
    geo.setDrawRange(0, k); pos.needsUpdate = true; colA.needsUpdate = true;
  });
  return <points geometry={geo} frustumCulled={false}><pointsMaterial size={3.2} sizeAttenuation={false} vertexColors transparent opacity={0.9} depthWrite={false} /></points>;
}

function Facilities() {
  const network = useApp((s) => s.network);
  const { gl } = useThree();
  const { geo, list } = useMemo(() => {
    const list = (network?.assets ?? []).filter((a) => a.at && a.type in POINT_KIND);
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(list.flatMap((a) => toVec(a.at!, 1.008))), 3));
    g.setAttribute("kind", new THREE.BufferAttribute(new Float32Array(list.map((a) => POINT_KIND[a.type as keyof typeof POINT_KIND])), 1));
    g.setAttribute("st", new THREE.BufferAttribute(new Float32Array(list.length), 1));
    g.setAttribute("shown", new THREE.BufferAttribute(new Float32Array(list.length), 1));
    g.setAttribute("pid", new THREE.BufferAttribute(new Float32Array(list.map((_, i) => i)), 1));
    return { geo: g, list };
  }, [network]);
  const mat = useMemo(() => facilityMaterial(), []);
  useFrame(() => {
    const s = get(), st = currentStage();
    const down = new Set(st?.down ?? []), backup = new Set(st?.backup ?? []);
    const stA = geo.getAttribute("st") as THREE.BufferAttribute, shown = geo.getAttribute("shown") as THREE.BufferAttribute;
    list.forEach((a, i) => { stA.setX(i, down.has(a.id) ? STATE.down : backup.has(a.id) ? STATE.backup : STATE.up); shown.setX(i, layerOn(a, s.view) ? 1 : 0); });
    stA.needsUpdate = true; shown.needsUpdate = true;
    mat.uniforms.uScale.value = Math.min(2, gl.getPixelRatio());
    mat.uniforms.uFocus.value = s.selected ? list.findIndex((a) => a.id === s.selected) : -1;
  });
  return <points geometry={geo} material={mat} frustumCulled={false} />;
}

/** Dependency overlay for the selected asset: arcs to what it needs (upstream) and to what needs it (downstream). */
function DependencyArcs() {
  const selected = useApp((s) => s.selected);
  const network = useApp((s) => s.network);
  const on = useApp((s) => s.layers.dependencies);
  const lines = useMemo(() => {
    if (!network || !selected || !on) return [];
    const by = new Map(network.assets.map((a) => [a.id, a]));
    return network.dependencies.filter((d) => d.upstream === selected || d.downstream === selected).map((d) => {
      const a = by.get(d.upstream)!, b = by.get(d.downstream)!;
      const pa = v3(mid(a), 1.01), pb = v3(mid(b), 1.01);
      const lift = pa.clone().add(pb).multiplyScalar(0.5).normalize().multiplyScalar(1.01 + Math.max(0.03, pa.distanceTo(pb) * 0.6));
      const curve = new THREE.QuadraticBezierCurve3(pa, lift, pb);
      const g = new THREE.BufferGeometry().setFromPoints(curve.getPoints(32));
      return new THREE.Line(g, new THREE.LineBasicMaterial({ color: d.type === "power" ? "#ffd36e" : d.type === "fuel" ? "#c08457" : "#c792ff", transparent: true, opacity: 0.9 }));
    });
  }, [network, selected, on]);
  return <>{lines.map((l, i) => <primitive key={i} object={l} />)}</>;
}

function CameraRig() {
  const { camera, gl, size } = useThree();
  const lastView = useRef<View | null>(null);
  const lastSel = useRef<string | null>(null);
  const drag = useRef<{ x: number; y: number; moved: number } | null>(null);
  useEffect(() => {
    const el = gl.domElement;
    const pick = (x: number, y: number) => {
      const s = get();
      if (!s.network || isIntro(s.view)) return;
      const r = el.getBoundingClientRect();
      let best: { id: string; d: number } | null = null;
      const p = new THREE.Vector3();
      const camDir = camera.position.clone().normalize();
      for (const a of s.network.assets) {
        if (!layerOn(a, s.view)) continue;
        const samples = a.at ? [a.at] : a.path!.filter((_, i) => i % 2 === 0);
        for (const q of samples) {
          p.set(...toVec(q, 1.005));
          if (p.dot(camDir) < 0.05) continue; // far side
          p.project(camera);
          const sx = ((p.x + 1) / 2) * r.width, sy = ((1 - p.y) / 2) * r.height;
          const d = Math.hypot(sx - (x - r.left), sy - (y - r.top)) - (a.at ? 3 : 0); // points win small ties
          if (d < 12 && (!best || d < best.d)) best = { id: a.id, d };
        }
      }
      if (best) select(best.id);
    };
    const down = (e: PointerEvent) => { drag.current = { x: e.clientX, y: e.clientY, moved: 0 }; };
    const move = (e: PointerEvent) => {
      if (!drag.current || isIntro(get().view)) return;
      const dx = e.clientX - drag.current.x, dy = e.clientY - drag.current.y;
      drag.current = { x: e.clientX, y: e.clientY, moved: drag.current.moved + Math.abs(dx) + Math.abs(dy) };
      const c = (orchestrator.get("cam") ?? [20, 25, 2.9]) as Cam;
      const k = 0.25 * (c[2] - 0.95);
      orchestrator.set("cam", [Math.max(-80, Math.min(80, c[0] + dy * k)), c[1] - dx * k, c[2]]);
    };
    const up = (e: PointerEvent) => { if (drag.current && drag.current.moved < 5) pick(e.clientX, e.clientY); drag.current = null; };
    const wheel = (e: WheelEvent) => {
      if (isIntro(get().view)) return;
      e.preventDefault();
      const c = (orchestrator.get("cam") ?? [20, 25, 2.9]) as Cam;
      orchestrator.set("cam", [c[0], c[1], Math.max(1.12, Math.min(6, 1 + (c[2] - 1) * Math.exp(e.deltaY * 0.0012)))]);
    };
    const key = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === "INPUT" || isIntro(get().view) || !e.altKey) return;
      const c = (orchestrator.get("cam") ?? [20, 25, 2.9]) as Cam;
      const d = ({ ArrowLeft: [0, -6, 1], ArrowRight: [0, 6, 1], ArrowUp: [5, 0, 1], ArrowDown: [-5, 0, 1], "=": [0, 0, 0.85], "-": [0, 0, 1.15] } as Record<string, number[]>)[e.key];
      if (!d) return;
      e.preventDefault();
      orchestrator.set("cam", [Math.max(-80, Math.min(80, c[0] + d[0])), c[1] + d[1], Math.max(1.12, Math.min(6, 1 + (c[2] - 1) * d[2]))]);
    };
    el.addEventListener("pointerdown", down); window.addEventListener("pointermove", move); window.addEventListener("pointerup", up);
    el.addEventListener("wheel", wheel, { passive: false }); window.addEventListener("keydown", key);
    return () => { el.removeEventListener("pointerdown", down); window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); el.removeEventListener("wheel", wheel); window.removeEventListener("keydown", key); };
  }, [gl, camera]);

  useFrame((_, dt) => {
    const s = get();
    orchestrator.policy.reduced = s.reduced;
    orchestrator.policy.paused = s.motionPaused;
    advance(dt * 1000, performance.now());
    orchestrator.tick(Math.min(100, dt * 1000));
    telemetry.frame(performance.now());
    const chapterF = s.reduced ? Math.round(introScroll.f) : introScroll.f;
    if (isIntro(s.view)) orchestrator.set("cam", camTarget(s.view, chapterF));
    else if (lastView.current !== s.view || lastSel.current !== s.selected) {
      const t = camTarget(s.view, 0), c = (orchestrator.get("cam") ?? t) as Cam;
      // globe -> region -> facility: one flight, the short way round, north kept up
      t[1] = (shortestAngle((c[1] * Math.PI) / 180, (t[1] * Math.PI) / 180) * 180) / Math.PI;
      orchestrator.to("cam", t, s.view === "focus" ? 1700 : 1400);
    }
    lastView.current = s.view; lastSel.current = s.selected;
    const [lat, lon, dist] = (orchestrator.get("cam") ?? [18, 30, 4.2]) as Cam;
    camera.position.set(...toVec({ lat, lon }, dist));
    // close in, look at the surface point rather than the centre so the facility stays in view with the horizon behind it
    const w = Math.max(0, Math.min(1, (2.0 - dist) / 0.9));
    camera.lookAt(new THREE.Vector3(...toVec({ lat, lon }, 1)).multiplyScalar(w));
    camera.up.set(0, 1, 0);
    (camera as THREE.PerspectiveCamera).aspect = size.width / size.height;
    (camera as THREE.PerspectiveCamera).updateProjectionMatrix();
  });
  return null;
}

function TelemetryProbe() {
  const { gl } = useThree();
  useEffect(() => {
    requestAnimationFrame(() => telemetry.mark("sceneLoadMs", performance.now()));
    const el = gl.domElement;
    const lost = (e: Event) => { e.preventDefault(); telemetry.contextLost(); set({ webgl: "lost" }); };
    const restored = () => set({ webgl: "ok" });
    el.addEventListener("webglcontextlost", lost); el.addEventListener("webglcontextrestored", restored);
    const iv = setInterval(() => { const i = gl.info; telemetry.sample({ calls: i.render.calls, triangles: i.render.triangles, points: i.render.points, geometries: i.memory.geometries, textures: i.memory.textures, programs: i.programs?.length ?? 0 }, get().network?.assets.length ?? 0); }, 500);
    const flush = setInterval(() => telemetry.flush(), 30000);
    return () => { clearInterval(iv); clearInterval(flush); el.removeEventListener("webglcontextlost", lost); el.removeEventListener("webglcontextrestored", restored); };
  }, [gl]);
  return null;
}

export default function Scene() {
  return (
    <Canvas className="globe" aria-hidden dpr={[1, 2]} gl={{ antialias: true, preserveDrawingBuffer: true }} camera={{ fov: 40, near: 0.01, far: 500, position: [0, 0, 4.2] }}
      onCreated={({ gl, scene, camera }) => { gl.setClearColor("#020308"); const t0 = performance.now(); gl.compile(scene, camera); telemetry.mark("shaderCompileMs", performance.now() - t0); }}>
      <TelemetryProbe />
      <Stars />
      <Earth />
      <Links />
      <Pulses />
      <Facilities />
      <DependencyArcs />
      <CameraRig />
    </Canvas>
  );
}
