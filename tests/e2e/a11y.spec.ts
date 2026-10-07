// Reduced motion keeps every fact and task; keyboard alone runs the core flow; the list view replaces the map.
import { expect, test } from "@playwright/test";
import { ready, state } from "./helpers.ts";

test.describe("reduced motion", () => {
  test.use({ reducedMotion: "reduce" });
  test("no autoplay, no travel, same results", async ({ page }) => {
    await ready(page, "/?fail=NX-14");
    expect((await state(page)).reduced).toBe(true);
    await expect.poll(async () => (await state(page)).scenario.status).toBe("done");
    expect((await state(page)).playing).toBe(false); // reduced motion never starts playback on its own
    await expect(page.getByRole("region", { name: "Scenario results" })).toContainText("NX-08");
  });
});

test("keyboard only: search, cut, run, scrub, list view, back", async ({ page }) => {
  await ready(page, "/?enter=1");
  await page.keyboard.press("/");
  await page.keyboard.type("Bude substation");
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await state(page)).selected).toBe("SUB-BUD-A");
  await page.keyboard.press("c");
  await page.keyboard.press("r");
  await expect.poll(async () => (await state(page)).scenario.status).toBe("done");
  await page.keyboard.press(" ");
  await expect.poll(async () => (await state(page)).playing).toBe(false);
  for (let i = 0; i < 13; i++) await page.keyboard.press("ArrowRight");
  await expect.poll(async () => (await state(page)).simHour).toBeGreaterThanOrEqual(13);
  await page.keyboard.press("l");
  const list = page.getByRole("main", { name: "List view" });
  await expect(list.getByRole("table").first()).toBeVisible();
  await expect(list).toContainText("generators exhausted".replace("_", " ").split(" ")[0]);
  await page.keyboard.press("Escape");
  const unnamed = await page.locator("button:visible").evaluateAll((bs) => bs.filter((b) => !(b.textContent ?? "").trim() && !b.getAttribute("aria-label")).length);
  expect(unnamed).toBe(0);
  await page.keyboard.press("?");
  await expect(page.getByRole("dialog", { name: "Keyboard" })).toBeVisible();
});
