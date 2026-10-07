// Blueprint 07, section 17: reveal layers, select a cable, cut it, watch traffic reroute, show overloaded alternates, escalate to a
// secondary facility failure, generate the resilience report. Then the deep link restores it.
import { expect, test } from "@playwright/test";
import { ready, state } from "./helpers.ts";

test("layers -> cut the Red Sea cable -> reroute -> overloaded alternates -> escalate -> resilience report", async ({ page }) => {
  await ready(page);
  const intro = page.getByLabel("Introduction");
  await expect(page.getByRole("heading", { name: /physical body/ })).toBeVisible();
  for (const n of [1, 2, 3]) {
    await intro.evaluate((el, k) => el.querySelectorAll("[data-chapter]")[k].scrollIntoView(), n);
    await expect.poll(async () => (await state(page)).view).toBe(`intro${n}`);
  }
  await expect(page.getByText(/31 submarine cables/)).toBeVisible();
  await page.getByRole("button", { name: "Open the resilience sandbox" }).click();
  await expect.poll(async () => (await state(page)).view).toBe("explore");

  // select a submarine cable through search
  await page.keyboard.press("Control+k");
  await page.getByPlaceholder(/Search assets/).fill("NX-14");
  await page.keyboard.press("Enter");
  const inspector = page.getByRole("complementary", { name: "Inspector" });
  await expect(inspector).toContainText("NX-14 Red Sea North");
  await expect(inspector).toContainText("210 Tbps");

  // cut it and run 48 hours: traffic reroutes onto the West Africa route, which runs into its reserve
  await page.getByRole("button", { name: "Cut NX-14" }).click();
  await page.getByRole("button", { name: "Run 48 hours" }).click();
  await expect.poll(async () => (await state(page)).scenario.status).toBe("done");
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  await page.getByRole("button", { name: "Clear selection" }).click();
  const results = page.getByRole("region", { name: "Scenario results" });
  await expect(results).toContainText("NX-08");
  await expect(results).toContainText("NX-09");
  await expect(results).toContainText(/would overload \d+ links/);
  await expect(results.getByRole("table")).toContainText("Marseille → Singapore");

  // escalate: the search picks the single-feed substation that hurts most (Bude) and the cascade runs
  await page.getByRole("button", { name: "Escalate" }).click();
  await expect.poll(async () => (await state(page)).scenario.escalation?.asset, { timeout: 30_000 }).toBe("SUB-BUD-A");
  await expect.poll(async () => (await state(page)).scenario.status).toBe("done");
  const slider = page.getByRole("slider", { name: "Scenario hour" });
  await slider.fill("14");
  await expect(results).toContainText("unserved");
  await expect(page.getByRole("list").filter({ hasText: "generators exhausted" }).first()).toBeVisible();
  await expect(results).toContainText(/Links in reserve/);

  // resilience report with remediation options
  await page.getByRole("button", { name: "Resilience report" }).click();
  const report = page.getByRole("region", { name: "Resilience report" });
  await expect(report).toContainText("Top remediation options", { timeout: 30_000 });
  await expect(report.locator(".remedies li")).toHaveCount(3);
  await expect(report).toContainText("72-hour generator fuel");
  await expect(report).toContainText("For this scenario alone the cheapest full fix is “Second grid feed for the Bude landing station");

  // deep link restores the scenario, hour and report
  await expect.poll(() => page.url()).toContain("fail=NX-14,SUB-BUD-A@1");
  await expect.poll(() => page.url()).toContain("view=report");
  const link = page.url().replace("http://127.0.0.1:8499", "");
  await ready(page, link);
  await expect.poll(async () => (await state(page)).view, { timeout: 30_000 }).toBe("report");
  await expect(page.getByRole("region", { name: "Resilience report" })).toContainText("Top remediation options", { timeout: 30_000 });
});
