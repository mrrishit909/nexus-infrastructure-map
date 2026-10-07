// Per-frame runtime outside React: the scenario clock as rendered, the motion orchestrator and telemetry.
import { Orchestrator } from "@nexus/motion";
import { Telemetry } from "@nexus/telemetry";
import { get, set } from "./store.ts";

export const orchestrator = new Orchestrator();
export const telemetry = new Telemetry((s) => {
  const api = process.env.NEXT_PUBLIC_API_URL;
  if (api && typeof navigator !== "undefined") navigator.sendBeacon?.(`${api}/v1/telemetry`, new Blob([JSON.stringify(s)], { type: "application/json" }));
});
export const clock = { hour: 0, lastSync: 0 };

/** Advance scenario time while playing (simulated hours per real second = speed). */
export function advance(dtMs: number, nowMs: number) {
  const s = get();
  if (Math.abs(clock.hour - s.simHour) > 0.5 && !s.playing) clock.hour = s.simHour; // scrubbed from the UI
  if (!s.playing || s.motionPaused || !s.scenario.result) return;
  clock.hour = Math.min(48, clock.hour + (dtMs / 1000) * s.speed);
  if (clock.hour >= 48) set({ playing: false, simHour: 48 });
  else if (nowMs - clock.lastSync > 100) { clock.lastSync = nowMs; set({ simHour: clock.hour }); }
}
export function scrub(h: number) { clock.hour = h; set({ simHour: h, playing: false }); }
