import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "./fixtures.ts";

const fixture = "/tests/terminal-output-dec09.fixture.ts";
const evidence = process.env.HARNESS_TERMINAL_DEC09_EVIDENCE;
async function capture(page: Page, name: string) {
  if (!evidence) return;
  mkdirSync(evidence, { recursive: true });
  await page.screenshot({ path: `${evidence}/${name}.png`, animations: "disabled" });
}
async function terminal(page: Page) {
  await page.setViewportSize({ width: 760, height: 320 });
  await page.goto("/tests/terminal-output-dec09.fixture.html");
  await expect(page.getByRole("button", { name: "Shell 1", exact: true })).toBeVisible({ timeout: 15000 });
  await expect(page.locator(".xterm-helper-textarea:visible")).toBeVisible();
}
async function output(page: Page) {
  await page.setViewportSize({ width: 760, height: 320 });
  await page.goto("/tests/terminal-output-dec09.fixture.html?panel=output");
  await expect(page.getByRole("combobox", { name: "Output Channel" })).toBeVisible({ timeout: 15000 });
}

test("terminal tabs support arrow, Home and End navigation without leaving the list", async ({ page }) => {
  await terminal(page);
  const first = page.getByRole("button", { name: "Shell 1", exact: true });
  await first.focus();
  await first.press("ArrowDown");
  await capture(page, "terminal-tabs-navigation");
  const second = page.getByRole("button", { name: "Shell 2", exact: true });
  await expect(second).toBeFocused();
  await second.press("End");
  await expect(page.getByRole("button", { name: "Shell 12", exact: true })).toBeFocused();
  await page.keyboard.press("Home");
  await expect(first).toBeFocused();
});

test("selecting a terminal reveals its active tab after the list overflows", async ({ page }) => {
  await terminal(page);
  await page.setViewportSize({ width: 760, height: 190 });
  await page.evaluate(async (path) => (await import(path)).select("shell-12"), fixture);
  await capture(page, "terminal-active-tab-reveal");
  await expect(page.getByRole("button", { name: "Shell 12", exact: true })).toBeInViewport();
});

test("collapsed terminal tabs accept clicks across the row", async ({ page }) => {
  await terminal(page);
  const sash = page.getByRole("separator", { name: "Resize terminal tabs" });
  await sash.dblclick();
  const row = page.getByRole("group", { name: "Shell 2", exact: true });
  await row.click({ position: { x: 7, y: 12 } });
  await capture(page, "terminal-collapsed-row-hit-target");
  await expect(row.getByRole("button")).toHaveAttribute("aria-pressed", "true");
});

test("terminal tab resizing remains available at the bottom of a scrolled list", async ({ page }) => {
  await page.setViewportSize({ width: 760, height: 190 });
  await page.goto("/tests/terminal-output-dec09.fixture.html");
  const last = page.getByRole("button", { name: "Shell 12", exact: true });
  await last.focus();
  const sash = page.getByRole("separator", { name: "Resize terminal tabs" });
  await capture(page, "terminal-scrolled-sash");
  expect(await sash.evaluate((element) => {
    const bounds = element.parentElement!.getBoundingClientRect();
    return document.elementFromPoint(bounds.left + 1, bounds.bottom - 12) === element;
  })).toBe(true);
});

test("terminal tab sash reports its maximum and supports Home and End", async ({ page }) => {
  await terminal(page);
  const sash = page.getByRole("separator", { name: "Resize terminal tabs" });
  await sash.focus();
  await sash.press("Home");
  await capture(page, "terminal-sash-range");
  await expect(sash).toHaveAttribute("aria-valuenow", "46");
  await sash.press("End");
  const max = await sash.getAttribute("aria-valuemax");
  expect(Number(max)).toBeGreaterThan(120);
  await expect(sash).toHaveAttribute("aria-valuenow", max!);
});

test("terminal tab resizing ignores composition and modified arrows", async ({ page }) => {
  await terminal(page);
  const sash = page.getByRole("separator", { name: "Resize terminal tabs" });
  const before = await sash.getAttribute("aria-valuenow");
  await sash.dispatchEvent("keydown", { key: "ArrowLeft", isComposing: true });
  await capture(page, "terminal-sash-composition");
  await expect(sash).toHaveAttribute("aria-valuenow", before!);
  await sash.dispatchEvent("keydown", { key: "ArrowRight", altKey: true });
  await capture(page, "terminal-sash-composition");
  await expect(sash).toHaveAttribute("aria-valuenow", before!);
});

test("dismissing a terminal error restores keyboard focus to its terminal", async ({ page }) => {
  await terminal(page);
  await page.evaluate(async (path) => (await import(path)).error("Terminal connection failed"), fixture);
  const dismiss = page.getByRole("button", { name: "Dismiss terminal error" });
  await dismiss.focus();
  await dismiss.press("Enter");
  await capture(page, "terminal-dismiss-focus");
  await expect(page.locator(".xterm-helper-textarea:visible")).toBeFocused();
});

test("failed terminal termination is visible and keeps its tab", async ({ page }) => {
  await terminal(page);
  await page.evaluate(async (path) => (await import(path)).failKill(), fixture);
  await page.getByRole("group", { name: "Shell 1", exact: true }).getByRole("button", { name: "Kill Terminal" }).click();
  await page.waitForTimeout(100);
  await capture(page, "terminal-kill-error");
  await expect(page.getByRole("alert")).toContainText("Terminal could not be terminated");
  await expect(page.getByRole("button", { name: "Shell 1", exact: true })).toBeVisible({ timeout: 15000 });
});

test("successful terminal refresh clears an old inventory error", async ({ page }) => {
  await terminal(page);
  await page.evaluate(async (path) => (await import(path)).failList(true), fixture);
  await page.getByRole("button", { name: "Refresh Terminals" }).click();
  await expect(page.getByRole("alert")).toContainText("Terminal inventory unavailable");
  await page.evaluate(async (path) => (await import(path)).failList(false), fixture);
  await page.getByRole("button", { name: "Refresh Terminals" }).click();
  await capture(page, "terminal-refresh-error-recovery");
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("empty terminal find query disables match navigation", async ({ page }) => {
  await terminal(page);
  await page.locator(".xterm-helper-textarea:visible").press("ControlOrMeta+f");
  await capture(page, "terminal-empty-find-actions");
  await expect(page.getByRole("button", { name: "Next Match", exact: true })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Previous Match", exact: true })).toBeDisabled();
});

test("terminal find does not steal Shift-modified find shortcuts", async ({ page }) => {
  await terminal(page);
  await page.locator(".xterm-helper-textarea:visible").press("ControlOrMeta+Shift+f");
  await capture(page, "terminal-shift-find-shortcut");
  await expect(page.getByRole("search", { name: "Terminal search" })).toHaveCount(0);
});

test("Output keeps its empty state after an empty append", async ({ page }) => {
  await output(page);
  await page.evaluate(async (path) => (await import(path)).append(""), fixture);
  await capture(page, "output-empty-append");
  await expect(page.getByText("No output yet", { exact: true })).toBeVisible();
});

test("Output disables Clear when its channel has no output", async ({ page }) => {
  await output(page);
  await capture(page, "output-empty-clear");
  await expect(page.getByRole("button", { name: "Clear Output" })).toBeDisabled();
});

test("Output does not override Shift-modified select-all shortcuts", async ({ page }) => {
  await output(page);
  await page.evaluate(async (path) => (await import(path)).append("Build output"), fixture);
  await page.getByLabel("Output content").press("ControlOrMeta+Shift+a");
  await capture(page, "output-shift-select-all");
  expect(await page.evaluate(() => getSelection()?.toString())).toBe("");
});

test("Output returns focus to the channel picker when its focused Clear action is retired", async ({ page }) => {
  await output(page);
  await page.evaluate(async (path) => (await import(path)).append("Build output"), fixture);
  const clear = page.getByRole("button", { name: "Clear Output" });
  await clear.focus();
  await page.evaluate(async (path) => (await import(path)).selectOutput(), fixture);
  await capture(page, "output-retired-clear-focus");
  await expect(page.getByRole("combobox", { name: "Output Channel" })).toBeFocused();
});
