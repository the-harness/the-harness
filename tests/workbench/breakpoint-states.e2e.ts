import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "./fixtures.ts";

const fixture = "/tests/breakpoint-states.fixture.ts";

async function capture(page: import("@playwright/test").Page, name: string) {
  const directory = process.env.BREAKPOINT_EVIDENCE;
  if (!directory) return;
  mkdirSync(directory, { recursive: true });
  await page.screenshot({ path: join(directory, `${name}.png`), animations: "disabled" });
}

test.use({ viewport: { width: 820, height: 340 } });

test("breakpoint glyphs honor enabled and disabled theme colors", async ({ page }) => {
  await page.goto("/tests/breakpoint-states.fixture.html");
  await page.evaluate(async (path) => (await import(path)).show("normal"), fixture);
  const enabled = page.locator(".harness-breakpoint:not(.disabled)");
  const disabled = page.locator(".harness-breakpoint.disabled");
  await expect(enabled).toBeVisible();
  await expect(disabled).toBeVisible();
  await capture(page, "theme-colors");
  await expect.poll(() => enabled.evaluate((node) => getComputedStyle(node, "::after").backgroundColor)).toBe("rgb(19, 194, 255)");
  await expect.poll(() => disabled.evaluate((node) => getComputedStyle(node, "::after").borderColor)).toBe("rgb(176, 144, 238)");
});

test("logpoints have a distinct glyph and identify themselves in the hover", async ({ page }) => {
  await page.goto("/tests/breakpoint-states.fixture.html");
  await page.evaluate(async (path) => (await import(path)).show("logpoint"), fixture);
  const glyph = page.locator(".harness-breakpoint");
  await expect(glyph).toBeVisible();
  await glyph.hover();
  const hover = page.locator(".monaco-hover:visible");
  await expect(hover).toContainText("value={first}");
  await capture(page, "logpoint-glyph");
  await expect(hover).toContainText("Logpoint at line 2");
  await expect(glyph).toHaveClass(/logpoint/);
  expect(await glyph.evaluate((node) => getComputedStyle(node, "::after").borderRadius)).toBe("0px");
});

test("editing before an inline breakpoint keeps its source column", async ({ page }) => {
  await page.goto("/tests/breakpoint-states.fixture.html");
  await page.evaluate(async (path) => {
    const api = await import(path);
    await api.show("column");
    api.editBeforeBreakpoint();
  }, fixture);
  await page.keyboard.type("    ");
  await page.locator(".harness-breakpoint").hover();
  await expect(page.locator(".monaco-hover:visible")).toContainText("line 2");
  await capture(page, "inline-column");
  await expect.poll(() => page.evaluate(async (path) => (await import(path)).snapshot(), fixture)).toEqual([
    { id: "column", line: 2, column: 12 },
  ]);
});

test("whole-line breakpoints stay at column one while following inserted lines", async ({ page }) => {
  await page.goto("/tests/breakpoint-states.fixture.html");
  await page.evaluate(async (path) => {
    const api = await import(path);
    await api.show("logpoint");
    api.editBeforeBreakpoint();
  }, fixture);
  await page.keyboard.type("  ");
  await expect.poll(() => page.evaluate(async (path) => (await import(path)).snapshot(), fixture)).toEqual([
    { id: "logpoint", line: 2, column: 1 },
  ]);
  await page.keyboard.press("Home");
  await page.keyboard.press("Home");
  await page.keyboard.press("Enter");
  await expect.poll(() => page.evaluate(async (path) => (await import(path)).snapshot(), fixture)).toEqual([
    { id: "logpoint", line: 3, column: 1 },
  ]);
});
