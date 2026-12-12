import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type Page } from "./fixtures.ts";

async function open(page: Page, official: boolean) {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 640, height: 480 });
  await page.route("**/theme-defaults", route => route.fulfill({ contentType: "text/html", body: '<!doctype html><div id="app"></div>' }));
  await page.goto("/theme-defaults");
  await page.evaluate(async official => (await import("/tests/theme-defaults.fixture.ts")).mount(official), official);
}

async function evidence(page: Page, name: string) {
  if (!process.env.FOUNDATION_EVIDENCE) return;
  await mkdir(process.env.FOUNDATION_EVIDENCE, { recursive: true });
  await page.screenshot({ path: join(process.env.FOUNDATION_EVIDENCE, `${name}.png`), animations: "disabled" });
}

test("Default clears a custom contrast theme when no bundled theme is available", async ({ page }) => {
  await open(page, false);
  const selector = page.getByRole("combobox", { name: "Color theme" });
  await selector.click();
  await page.getByRole("option", { name: "Custom Contrast", exact: true }).click();
  await selector.click();
  await page.getByRole("option", { name: "Default", exact: true }).click();
  await evidence(page, "default-reset");
  await expect(page.locator("body")).toHaveCSS("background-color", "rgb(18, 19, 20)");
  expect(await page.locator("html").evaluate(element => element.style.getPropertyValue("--contrast-active-border"))).toBe("");
  expect(await page.evaluate(async () => (await import("/tests/theme-defaults.fixture.ts")).defaultTokenColor())).toBe("rgb(86, 156, 214)");
  await page.emulateMedia({ colorScheme: "light" });
  await expect(page.locator("body")).toHaveCSS("background-color", "rgb(255, 255, 255)");
});

test("Default uses the built-in 2026 palette when the system scheme changes", async ({ page }) => {
  await open(page, true);
  await evidence(page, "default-2026-dark");
  await expect.soft(page.locator("body")).toHaveCSS("background-color", "rgb(18, 19, 20)");
  await page.emulateMedia({ colorScheme: "light" });
  await evidence(page, "default-2026-light");
  await expect.soft(page.locator("body")).toHaveCSS("background-color", "rgb(255, 255, 255)");
});

test("explicit custom themes survive system changes until Default is selected", async ({ page }) => {
  await open(page, false);
  const selector = page.getByRole("combobox", { name: "Color theme" });
  await selector.click();
  await page.getByRole("option", { name: "Custom Contrast", exact: true }).click();
  await page.emulateMedia({ colorScheme: "light" });
  await expect(page.locator("body")).toHaveCSS("background-color", "rgb(64, 36, 64)");
  await selector.click();
  await page.getByRole("option", { name: "Default", exact: true }).click();
  await evidence(page, "system-default-light");
  await expect(page.locator("body")).toHaveCSS("background-color", "rgb(255, 255, 255)");
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(page.locator("body")).toHaveCSS("background-color", "rgb(18, 19, 20)");
});
