// Visual regression on key motion states: the layer reveal, the cut with traffic rerouted, the cascade at its worst, the report.
import { expect, test } from "@playwright/test";
import { ready, state } from "./helpers.ts";

test.use({ reducedMotion: "reduce" }); // settled states; pulses and the criticality rhythm are still

test("layers revealed, reroute after the cut, cascade at hour 14, report", async ({ page }) => {
  test.skip(process.platform !== "darwin", "Baselines are macOS renders: Linux CI substitutes other system fonts and draws WebGL with software GL, so a few percent of the pixels differ. Run this spec locally on macOS.");
  await ready(page);
  await page.getByLabel("Introduction").evaluate((el) => el.querySelectorAll("[data-chapter]")[2].scrollIntoView());
  await expect.poll(async () => (await state(page)).view).toBe("intro2");
  await page.waitForTimeout(1200);
  await expect(page).toHaveScreenshot("layers-telecom.png");
  await ready(page, "/?fail=NX-14&t=2");
  await expect.poll(async () => (await state(page)).scenario.status).toBe("done");
  await page.waitForTimeout(1500);
  await expect(page).toHaveScreenshot("reroute-after-cut.png", { mask: [page.locator(".clock"), page.locator(".hud")] });
  await ready(page, "/?fail=NX-14,SUB-BUD-A@1&t=14");
  await expect.poll(async () => (await state(page)).scenario.status).toBe("done");
  await page.waitForTimeout(1500);
  await expect(page).toHaveScreenshot("cascade-hour-14.png", { mask: [page.locator(".clock")] });
  await page.getByRole("button", { name: "Resilience report" }).click();
  await expect(page.getByRole("region", { name: "Resilience report" })).toContainText("Top remediation options", { timeout: 30_000 });
  await expect(page.getByRole("region", { name: "Resilience report" })).toHaveScreenshot("report.png", { mask: [page.locator(".report .muted")] });
});
