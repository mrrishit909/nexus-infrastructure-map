// Realistic failures of the product itself, and recovery: the simulation engine crashes mid-scenario; the GPU context is lost.
import { expect, test } from "@playwright/test";
import { ready, state } from "./helpers.ts";
// Chrome on the Linux CI runner sometimes crashes the tab ("This page couldn't load") right after a WebGL context is
// lost on purpose; the app's own handler only flips a flag. On CI these tests get two retries and must still pass.
test.describe.configure({ retries: process.env.CI ? 2 : 0 });

test("engine crash: detected, restarted, scenario replayed identically from its inputs", async ({ page }) => {
  await ready(page, "/?fail=NX-14,SUB-BUD-A@1&t=14");
  await expect.poll(async () => (await state(page)).scenario.status).toBe("done");
  const before = (await state(page)).scenario.result!.hash;
  await page.getByRole("button", { name: /Failure lab/ }).click();
  await page.getByRole("menuitem", { name: "Crash the simulation engine" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Simulation engine" })).toBeVisible({ timeout: 10_000 });
  await expect(page.getByRole("log", { name: "Notifications" })).toContainText("Replay identical", { timeout: 30_000 });
  const s = await state(page);
  expect(s.engine).toMatchObject({ status: "ok", replayMatched: true });
  expect(s.scenario.result!.hash).toBe(before);
});

test("GPU context loss falls back to the list view and comes back", async ({ page }) => {
  await ready(page, "/?enter=1");
  await page.evaluate(() => { const ext = document.querySelector<HTMLCanvasElement>(".globe canvas")!.getContext("webgl2")!.getExtension("WEBGL_lose_context")!; (window as unknown as { __lose: unknown }).__lose = ext; ext.loseContext(); });
  await expect.poll(async () => (await state(page)).webgl).toBe("lost");
  await expect(page.getByRole("main", { name: "List view" })).toContainText("GPU context was lost");
  await page.evaluate(() => (window as unknown as { __lose: { restoreContext(): void } }).__lose.restoreContext());
  await expect.poll(async () => (await state(page)).webgl).toBe("ok");
});

test("tenant layer: the private route appears and changes the scenario", async ({ page }) => {
  await ready(page, "/?fail=NX-14,SUB-BUD-A@1");
  await expect.poll(async () => (await state(page)).scenario.status).toBe("done");
  await page.getByRole("button", { name: "Tenant layer" }).click();
  await expect.poll(async () => (await state(page)).assets).toBe(219);
  await expect.poll(async () => (await state(page)).scenario.status).toBe("done");
  // the private Marseille-Lisbon wave carries traffic once the tenant's layer is in the model
  const carried = await page.evaluate(() => (window as unknown as { __nexus: { state: () => { scenario: { result: { stages: { links: Record<string, { loadAB: number; loadBA: number }> }[] } } } } }).__nexus.state().scenario.result.stages.some((s) => (s.links["PV-LINK-1"]?.loadAB ?? 0) + (s.links["PV-LINK-1"]?.loadBA ?? 0) > 0));
  expect(carried).toBe(true);
  await page.getByRole("button", { name: "Tenant layer" }).click();
  await expect.poll(async () => (await state(page)).assets).toBe(217);
});
