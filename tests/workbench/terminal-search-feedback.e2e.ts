import { expect, test } from "./fixtures.ts";
import { mockTerminalTransport } from "./terminal-transport.ts";

test.use({ webServerFromWorkspaceRoot: true });

test.beforeEach(async ({ page }) => {
  await mockTerminalTransport(page, { list: () => [{ id: "search-shell", title: "Search shell", cwd: "/workspace", pid: 1, cols: 80, rows: 24, exited: false, exitCode: null }] });
  await page.goto("/tests/mount.html?entry=/tests/ui-terminal-panel.fixture.ts");
  await page.locator(".xterm-helper-textarea:visible").press("ControlOrMeta+f");
});

test("typing in terminal search selects the matching text immediately", async ({ page }) => {
  await page.getByRole("textbox", { name: "Find in terminal" }).fill("Terminal");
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
  await page.locator(".xterm-helper-textarea:visible").press("Shift+F10");
  await expect(page.getByRole("menuitem", { name: "Copy", exact: true })).toBeDisabled();
});

test("terminal search reports queries with no matching output", async ({ page }) => {
  const input = page.getByRole("textbox", { name: "Find in terminal" });
  await input.fill("absent-query");
  await input.press("Enter");
  await expect(page.getByRole("status")).toHaveText("No results");
  await expect(input).toHaveAttribute("aria-invalid", "true");
});
