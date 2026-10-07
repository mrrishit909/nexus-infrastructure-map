// View states as a deterministic machine (packages/motion). The store asks it which view follows an event; the scene animates
// toward that view's camera and layer targets. Reduced motion changes how fast, never where.
import { transition, type MachineDef } from "@nexus/motion";

export type View = "intro0" | "intro1" | "intro2" | "intro3" | "explore" | "focus" | "scenario" | "report";
export type JourneyEvent = { type: "CHAPTER"; n: number } | { type: "ENTER" } | { type: "SELECT" } | { type: "RUN" } | { type: "REPORT" } | { type: "BACK" } | { type: "CLEAR" };

const intro = (n: number): View => (["intro0", "intro1", "intro2", "intro3"] as const)[Math.max(0, Math.min(3, n))];
const introState = { on: { CHAPTER: (e: { n: number }) => intro(e.n), ENTER: "explore" as View, SELECT: "focus" as View, RUN: "scenario" as View } };

export const journey: MachineDef<View, JourneyEvent> = {
  initial: "intro0",
  states: {
    intro0: introState, intro1: introState, intro2: introState, intro3: introState,
    explore: { on: { SELECT: "focus", RUN: "scenario", CHAPTER: (e) => intro(e.n) } },
    focus: { on: { SELECT: "focus", RUN: "scenario", BACK: "explore", CLEAR: "explore" } },
    scenario: { on: { SELECT: "scenario", RUN: "scenario", REPORT: "report", BACK: "explore", CLEAR: "explore" } },
    report: { on: { BACK: "scenario", CLEAR: "explore", RUN: "scenario" } },
  },
};
export const next = (v: View, e: JourneyEvent) => transition(journey, v, e);
export const isIntro = (v: View) => v.startsWith("intro");

/** Which layers each intro chapter reveals (the sandbox shows whatever the layer toggles say). */
export const CHAPTER_LAYERS: Record<string, string[]> = {
  intro0: [],
  intro1: ["power"],
  intro2: ["power", "telecom"],
  intro3: ["power", "telecom", "facilities"],
};
