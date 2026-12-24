import { mkdirSync } from "node:fs";
import { expect, test } from "./fixtures.ts";
import { mockTerminalTransport } from "./terminal-transport.ts";

test.use({ webServerFromWorkspaceRoot: true });

const evidence = process.env.HARNESS_TERMINAL_EVIDENCE;
test.beforeEach(async ({ page }) => {
  await mockTerminalTransport(page, { list: () => [{ id: "search-shell", title: "Search shell", cwd: "/workspace", pid: 1, cols: 80, rows: 24, exited: false, exitCode: null }] });
  await page.goto("/tests/terminal-exit.fixture.html");
  await page.locator(".xterm-helper-textarea:visible").press("ControlOrMeta+f");
});

test("typing in terminal search selects the matching text immediately", async ({ page }) => {
  await page.getByRole("textbox", { name: "Find in terminal" }).fill("Terminal");
  if (evidence) {
    mkdirSync(evidence, { recursive: true });
    await page.screenshot({ path: `${evidence}/typing.png` });
  }
  await page.locator(".xterm-helper-textarea:visible").press("Shift+F10");
  await expect(page.getByRole("menuitem", { name: "Copy", exact: true })).toBeEnabled();
  await page.keyboard.press("Escape");
});

test("clearing terminal search removes the old selected result", async ({ page }) => {
  const input = page.getByRole("textbox", { name: "Find in terminal" });
  await input.fill("Terminal");
  await input.press("Enter");
  await page.locator(".xterm-helper-textarea:visible").press("Shift+F10");
  await expect(page.getByRole("menuitem", { name: "Copy", exact: true })).toBeEnabled();
  await page.keyboard.press("Escape");
  await input.fill("");
  if (evidence) await page.screenshot({ path: `${evidence}/clearing.png` });
  await page.locator(".xterm-helper-textarea:visible").press("Shift+F10");
  await expect(page.getByRole("menuitem", { name: "Copy", exact: true })).toBeDisabled();
});

test("terminal search reports queries with no matching output", async ({ page }) => {
  const input = page.getByRole("textbox", { name: "Find in terminal" });
  await input.fill("absent-query");
  await input.press("Enter");
  if (evidence) await page.screenshot({ path: `${evidence}/missing.png` });
  await expect(page.getByRole("status")).toHaveText("No results");
  await expect(input).toHaveAttribute("aria-invalid", "true");
});
