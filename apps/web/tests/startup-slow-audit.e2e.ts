import { test, expect, evidence, readFileSync } from "./auth-connection-audit-support.ts";

test("slow startup offers a reload action without claiming the module failed", async ({ page, preview }) => {
  await page.addInitScript(() => {
    const nativeSetTimeout = window.setTimeout.bind(window);
    window.setTimeout = ((fn: TimerHandler, timeout?: number, ...args: unknown[]) => nativeSetTimeout(fn, timeout === 15_000 ? 100 : timeout, ...args)) as typeof setTimeout;
  });
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8").replace('src="/src/main.ts"', 'src="/slow-audit.js"');
  await page.route("**/slow-audit?*", (route) => route.fulfill({ contentType: "text/html", body: html }));
  await page.route("**/slow-audit.js", (route) => route.fulfill({ contentType: "text/javascript", body: "" }));
  await page.goto(`${preview}/slow-audit?token=auth-audit-preview`);
  await page.waitForTimeout(200);
  await evidence(page, "slow-startup-recovery");
  await expect(page.getByRole("status")).toContainText("longer than expected");
  await expect(page.getByRole("link", { name: "Reload Harness", exact: true })).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
});
