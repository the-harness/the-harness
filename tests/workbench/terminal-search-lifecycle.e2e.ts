import { mkdirSync } from "node:fs";
import { expect, test } from "./fixtures.ts";
import { mockTerminalTransport } from "./terminal-transport.ts";

test.use({ webServerFromWorkspaceRoot: true });
const evidence = process.env.HARNESS_TERMINAL_EVIDENCE;
let append: (data: string) => void;
test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 420 });
  await mockTerminalTransport(page, {
    list: () => [{ id: "search-lifecycle", title: "Search shell", cwd: "/workspace", pid: 1, cols: 80, rows: 24, exited: false, exitCode: null }],
    onStream: (write) => { append = write; },
  });
  await page.goto("/tests/terminal-exit.fixture.html");
  await page.locator(".xterm-helper-textarea:visible").press("ControlOrMeta+f");
});

test("terminal search refreshes a missing result when matching output arrives", async ({ page }) => {
  const query = page.getByRole("textbox", { name: "Find in terminal" });
  await query.fill("BUILD_OK");
  await expect(page.getByRole("status")).toHaveText("No results");
  append("BUILD_OK\r\n");
  await page.waitForTimeout(150);
  if (evidence) { mkdirSync(evidence, { recursive: true }); await page.screenshot({ path: `${evidence}/search-live.png` }); }
  await expect(page.getByRole("status")).toHaveCount(0);
  await expect(query).not.toHaveAttribute("aria-invalid", "true");
});

test("find shortcut in terminal search reselects the query and prevents browser find", async ({ page }) => {
  const query = page.getByRole("textbox", { name: "Find in terminal" });
  await query.fill("Terminal");
  await query.press("ArrowLeft");
  await page.evaluate(() => {
    window.addEventListener("keydown", (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f") setTimeout(() => document.body.dataset.findPrevented = String(event.defaultPrevented), 0);
    }, { capture: true });
  });
  await query.press("ControlOrMeta+f");
  await page.waitForTimeout(100);
  if (evidence) { mkdirSync(evidence, { recursive: true }); await page.screenshot({ path: `${evidence}/search-shortcut.png` }); }
  await expect.poll(() => query.evaluate((element: HTMLInputElement) => [element.selectionStart, element.selectionEnd])).toEqual([0, 8]);
  await expect(page.locator("body")).toHaveAttribute("data-find-prevented", "true");
});
