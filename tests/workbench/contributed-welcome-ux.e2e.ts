import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "./fixtures.ts";

test.setTimeout(120_000);

async function capture(page: import("@playwright/test").Page, issue: string) {
  const directory = resolve("temp/artifacts/contributed-views-round3");
  mkdirSync(directory, { recursive: true });
  await page.screenshot({ path: `${directory}/${issue}-${process.env.UX_EVIDENCE_PHASE ?? "after"}.png` });
}

test("welcome command links decode and forward their argument array", async ({ page }) => {
  await page.goto("/tests/contributed-welcome-ux.fixture.html");
  await page.getByRole("button", { name: "Open workspace" }).click();
  await capture(page, "command-arguments");
  await expect(page.locator("output")).toHaveText(JSON.stringify({ command: "extension.open", args: ["workspace alpha", 7] }));
});

test("welcome documentation links render as usable hyperlinks", async ({ page }) => {
  await page.goto("/tests/contributed-welcome-ux.fixture.html?mode=links");
  await expect(page.locator(".ext-welcome-view")).toBeVisible();
  await capture(page, "documentation-link");
  await expect(page.getByRole("link", { name: "extension guide" })).toHaveAttribute("href", "https://example.com/guide");
});

test("welcome text with long workspace paths stays inside its view", async ({ page }) => {
  await page.goto("/tests/contributed-welcome-ux.fixture.html?mode=overflow");
  await expect(page.locator(".ext-welcome-view")).toBeVisible();
  await capture(page, "welcome-overflow");
  const sizes = await page.locator(".ext-welcome-view").evaluate((element) => ({ width: element.clientWidth, scroll: element.scrollWidth }));
  expect(sizes.scroll).toBeLessThanOrEqual(sizes.width);
});
