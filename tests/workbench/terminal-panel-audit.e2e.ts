import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "./fixtures.ts";
import { mockTerminalTransport } from "./terminal-transport.ts";
import type { TerminalEvent } from "../../packages/terminal/src/contract.ts";

test.use({ webServerFromWorkspaceRoot: true });
const evidence = process.env.HARNESS_TERMINAL_AUDIT_EVIDENCE;
async function capture(page: Page, name: string) {
  if (!evidence) return;
  mkdirSync(evidence, { recursive: true });
  await page.screenshot({ path: `${evidence}/${name}.png`, animations: "disabled" });
}
const shell = { id: "audit-shell", title: "Audit shell", cwd: "/workspace", pid: 1, cols: 80, rows: 24, exited: false, exitCode: null };
async function terminal(page: Page, exited = false) {
  let send!: (event: TerminalEvent) => void;
  let available = true;
  await mockTerminalTransport(page, {
    list: () => available ? [{ ...shell, exited, exitCode: exited ? 23 : null }] : [],
    onEvent: (_id, emit) => { send = emit; },
  });
  await page.goto("/tests/terminal-exit.fixture.html");
  await expect(page.locator(".xterm-helper-textarea:visible")).toBeVisible();
  await expect.poll(() => !!send).toBe(true);
  return { send: (event: TerminalEvent) => send(event), remove: () => { available = false; send({ type: "removed" }); } };
}

test("terminal removes a shell closed by another client from its visible tabs", async ({ page }) => {
  const stream = await terminal(page);
  stream.remove();
  await page.waitForTimeout(150);
  await capture(page, "terminal-removed");
  await expect(page.getByRole("button", { name: "Audit shell", exact: true })).toHaveCount(0);
  await expect(page.getByText("No active terminals", { exact: true })).toBeVisible();
});

test("terminal reopens Find with results from output received while Find was closed", async ({ page }) => {
  const stream = await terminal(page);
  const input = page.locator(".xterm-helper-textarea:visible");
  await input.press("ControlOrMeta+f");
  const find = page.getByRole("textbox", { name: "Find in terminal" });
  await find.fill("SEARCH_RECOVERED");
  await expect(find).toHaveAttribute("aria-invalid", "true");
  await find.press("Escape");
  stream.send({ type: "data", data: "SEARCH_RECOVERED\r\n" });
  await page.waitForTimeout(100);
  await input.press("ControlOrMeta+f");
  await capture(page, "terminal-search-reopen");
  await expect(find).not.toHaveAttribute("aria-invalid", "true");
});

test("terminal restored after exit shows its process exit code in the buffer", async ({ page }) => {
  await terminal(page, true);
  await page.waitForTimeout(100);
  await capture(page, "terminal-exit-code");
  await page.locator(".xterm-helper-textarea:visible").press("ControlOrMeta+f");
  const find = page.getByRole("textbox", { name: "Find in terminal" });
  await find.fill("Process exited with code 23");
  await expect(find).not.toHaveAttribute("aria-invalid", "true");
});

test("terminal tabs leave room to read terminal content in a narrow panel", async ({ page }) => {
  await page.setViewportSize({ width: 220, height: 420 });
  await terminal(page);
  await capture(page, "terminal-narrow-tabs");
  await expect.poll(() => page.locator(".xterm:visible").evaluate((element) => element.getBoundingClientRect().width)).toBeGreaterThanOrEqual(130);
  await page.locator(".xterm-helper-textarea:visible").press("ControlOrMeta+f");
  const find = page.getByRole("textbox", { name: "Find in terminal" });
  await find.fill("absent");
  await expect(page.getByRole("status")).toHaveText("No results");
  expect(await find.evaluate((element) => element.getBoundingClientRect().width)).toBeGreaterThanOrEqual(32);
  await expect(page.getByRole("button", { name: "Close terminal search" })).toBeInViewport();
});

