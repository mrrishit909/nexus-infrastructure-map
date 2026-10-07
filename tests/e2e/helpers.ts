import { expect, type Page } from "@playwright/test";

type S = Record<string, unknown> & { scenario: { status: string; failures: { asset: string }[]; result: { stages: unknown[]; events: unknown[]; hash: string } | null; escalation?: { asset: string } }; report: { status: string } };
export const state = (page: Page) => page.evaluate(() => {
  const h = (window as unknown as { __nexus?: { state: () => Record<string, unknown> } }).__nexus;
  if (!h) return { view: null, load: { status: "booting" } } as unknown as S;
  const s = h.state() as Record<string, unknown> & S;
  return { view: s.view, selected: s.selected, load: s.load, engine: s.engine, simHour: s.simHour, playing: s.playing, reduced: s.reduced, listView: s.listView, webgl: s.webgl, privateLayer: s.privateLayer,
    scenario: { status: s.scenario.status, failures: s.scenario.failures, escalation: s.scenario.escalation, result: s.scenario.result && { stages: s.scenario.result.stages.length, events: s.scenario.result.events.length, hash: s.scenario.result.hash } },
    report: { status: s.report.status }, assets: (s.network as { assets: unknown[] } | null)?.assets.length } as unknown as S;
});
export async function ready(page: Page, url = "/") {
  await page.goto(url);
  await expect.poll(async () => (await state(page)).load, { timeout: 30_000 }).toMatchObject({ status: "ready" });
}
