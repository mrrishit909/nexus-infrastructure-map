// Records the section 17 demo as a captioned video (docs/video/demo.webm -> convert to mp4 with ffmpeg). Drives the static export
// served by scripts/serve.ts on :8499. Captions are an overlay injected for the recording only.
import { chromium, type Page } from "@playwright/test";
import { mkdirSync, renameSync } from "node:fs";

const url = process.env.URL ?? "http://127.0.0.1:8499/";
const browser = await chromium.launch({ channel: "chrome", headless: process.env.HEADFUL !== "1", args: ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"] });
mkdirSync("docs/video", { recursive: true });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, recordVideo: { dir: "docs/video", size: { width: 1280, height: 720 } } });
const page = await ctx.newPage();
const wait = (ms: number) => page.waitForTimeout(ms);
async function caption(p: Page, text: string, ms = 3500) {
  await p.evaluate((t) => {
    let el = document.getElementById("rec-caption");
    if (!el) { el = document.createElement("div"); el.id = "rec-caption"; el.style.cssText = "position:fixed;left:50%;bottom:112px;transform:translateX(-50%);z-index:99;max-width:820px;padding:10px 16px;border-radius:10px;background:rgba(2,3,8,.9);border:1px solid #5ef2c2;color:#e6ebf2;font:15px/1.4 system-ui;text-align:center;pointer-events:none"; document.body.appendChild(el); }
    el.textContent = t;
  }, text);
  await wait(ms);
}
const st = <T>(f: string) => page.evaluate((f) => new Function("s", `return ${f}`)((window as unknown as { __nexus: { state: () => unknown } }).__nexus.state()), f) as Promise<T>;
const until = async (f: string, ms = 60_000) => { const t = Date.now(); while (!(await st<boolean>(f))) { if (Date.now() - t > ms) throw new Error(`timeout: ${f}`); await wait(200); } };

await page.goto(url);
await until("s.load.status === 'ready'");
await caption(page, "NEXUS: a synthetic map of the physical internet. Real coastal cities, invented cables, stations, substations and data centres.", 8000);
const intro = page.getByLabel("Introduction");
const scroll = async (n: number) => { for (let i = 0; i < n; i++) { await intro.evaluate((el) => el.scrollBy(0, 70)); await wait(110); } };
await caption(page, "Scrolling reveals the layers. First power: plants, substations and the fuel pipelines behind them.", 200);
await scroll(30); await wait(3500);
await caption(page, "Then the cables: 31 submarine cables and 16 land links. Moving dots are traffic; more dots, more terabits.", 200);
await scroll(26); await wait(4500);
await caption(page, "Then everything that depends on them. Some dependencies are single points of failure.", 200);
await scroll(26); await wait(3500);
await page.getByRole("button", { name: "Open the resilience sandbox" }).click();
await caption(page, "The story hands over to the working sandbox on the same globe.", 3000);
await page.keyboard.press("Control+k");
await page.getByPlaceholder(/Search assets/).pressSequentially("NX-14", { delay: 90 });
await wait(500);
await page.keyboard.press("Enter");
await caption(page, "Select a cable: NX-14 Red Sea North, 210 Tbps each way. The camera flies to it; the arcs show what it depends on.", 5500);
await page.getByRole("button", { name: "Cut NX-14" }).click();
await page.getByRole("button", { name: "Run 48 hours" }).click();
await until("s.scenario.status === 'done'");
await page.getByRole("button", { name: "Pause", exact: true }).click();
await page.getByRole("slider", { name: "Scenario hour" }).fill("2");
await page.getByRole("button", { name: "Clear selection" }).click();
await caption(page, "Cut it. Capacity-aware routing moves Europe–Asia traffic onto the West Africa route; those cables now run in their reserve (amber).", 7000);
await caption(page, "Plain shortest-path routing would have overloaded four links to over 200%. Latency to the Gulf jumps from 29 ms to 229 ms.", 6500);
await page.getByRole("button", { name: "Escalate" }).click();
await until("s.scenario.escalation && s.scenario.status === 'done'");
await caption(page, "Escalate: the engine searches the 19 single-feed substations for the worst next failure. It is Bude, where two transatlantic cables land.", 7000);
await page.getByRole("slider", { name: "Scenario hour" }).fill("0");
await page.getByRole("button", { name: "Play", exact: true }).click();
await caption(page, "Bude's landing station runs on generators for 12 hours, then goes dark at hour 13 and takes its cables with it.", 8000);
await page.getByRole("slider", { name: "Scenario hour" }).fill("14");
await caption(page, "Hour 14: 145 Tbps cannot be carried and six links are full (red). The events log shows the cause of every failure.", 9000);
await page.getByRole("button", { name: "Resilience report" }).click();
await until("s.report.status === 'done'");
await caption(page, "The resilience report tests seven remedies on this scenario and on 1,000 simulated years of random failures.", 6000);
await caption(page, "For this scenario, Bude's second feed ($5M) fixes it, but it is worth little in a normal year. 72-hour generator fuel at every single-feed station ($9M) ranks first.", 8000);
await page.getByRole("button", { name: /Failure lab/ }).click();
await page.getByRole("menuitem", { name: "Crash the simulation engine" }).click();
await caption(page, "Failure: the simulation engine crashes. The page notices, restarts it and replays the scenario from its inputs and seed.", 6000);
await until("s.engine.status === 'ok' && s.engine.replayMatched === true", 30_000);
await caption(page, "Replay identical: same events, same digest.", 3500);
await page.getByRole("button", { name: "Tenant layer" }).click();
await caption(page, "A tenant's private layer: a Marseille–Lisbon route and an edge site only that telecom operator can see. The scenario re-runs with it.", 6500);
await page.keyboard.press("l");
await caption(page, "Every fact on the map is also in tables, without WebGL or motion.", 4500);
await page.keyboard.press("l");
await page.getByRole("button", { name: "Reduced motion" }).click();
await caption(page, "Reduced motion: camera flights and traffic pulses stop; states change instantly and the numbers stay.", 5000);
await caption(page, "Synthetic data throughout. Code, tests and the write-up: github.com/mrrishit909/nexus-infrastructure-map.", 7500);
console.log(JSON.stringify(await page.evaluate(() => (window as unknown as { __nexus: { telemetry: () => unknown } }).__nexus.telemetry())));
const v = page.video();
await ctx.close();
await browser.close();
if (v) renameSync(await v.path(), "docs/video/demo.webm");
console.log("wrote docs/video/demo.webm");
