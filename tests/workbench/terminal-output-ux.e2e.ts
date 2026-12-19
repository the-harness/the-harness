import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "./fixtures.ts";
import { mockTerminalTransport } from "./terminal-transport.ts";

test.use({ webServerFromWorkspaceRoot: true });

const evidence = process.env.HARNESS_TERMINAL_UX_EVIDENCE;
const info = { id: "ux-shell", title: "UX shell", cwd: "/workspace", pid: 1, cols: 80, rows: 24, exited: false, exitCode: null };

async function capture(page: Page, name: string) {
  if (!evidence) return;
  mkdirSync(evidence, { recursive: true });
  await page.screenshot({ path: `${evidence}/${name}.png` });
}

async function openTerminal(page: Page) {
  await mockTerminalTransport(page, { list: () => [info], onStream: (write) => write("TARGET first\r\nTARGET second\r\n") });
  await page.goto("/tests/terminal-exit.fixture.html");
  return page.locator(".xterm-helper-textarea:visible");
}

test("terminal shortcuts leave AltGr modifier combinations available to the shell", async ({ page }) => {
  const input = await openTerminal(page);
  await input.press("Control+Alt+f");
  await capture(page, "terminal-altgr");
  await expect(page.getByRole("search", { name: "Terminal search" })).toHaveCount(0);
});

test("terminal search lets an IME accept its candidate without navigating matches", async ({ page }) => {
  const input = await openTerminal(page);
  await input.press("ControlOrMeta+f");
  const find = page.getByRole("textbox", { name: "Find in terminal" });
  await find.fill("TARGET");
  const prevented = await find.evaluate((element) => {
    const event = new KeyboardEvent("keydown", { key: "Enter", code: "Enter", isComposing: true, bubbles: true, cancelable: true });
    element.dispatchEvent(event);
    return event.defaultPrevented;
  });
  await capture(page, "terminal-ime-enter");
  expect(prevented).toBe(false);
  await expect(find).toBeFocused();
});

test("terminal match buttons preserve query focus for pointer navigation", async ({ page }) => {
  const input = await openTerminal(page);
  await input.press("ControlOrMeta+f");
  const find = page.getByRole("textbox", { name: "Find in terminal" });
  await find.fill("TARGET");
  await page.getByRole("button", { name: "Next Match", exact: true }).click();
  await capture(page, "terminal-find-pointer");
  await expect(find).toBeFocused();
});

test("terminal reconnects when its output stream ends before the process exits", async ({ page }) => {
  let disconnect: ((error?: string) => void) | undefined;
  let attachments = 0;
  await mockTerminalTransport(page, { list: () => [info], onDisconnect: (end) => { disconnect = end; attachments++; } });
  await page.goto("/tests/terminal-exit.fixture.html");
  await expect.poll(() => !!disconnect).toBe(true);
  disconnect!();
  await page.waitForTimeout(150);
  await capture(page, "terminal-stream-ended");
  await expect.poll(() => attachments, { timeout: 4000 }).toBeGreaterThan(1);
});

test("terminal reports a failed attachment while retrying the connection", async ({ page }) => {
  let disconnect: ((error?: string) => void) | undefined;
  await mockTerminalTransport(page, { list: () => [info], onDisconnect: (end) => { disconnect = end; } });
  await page.goto("/tests/terminal-exit.fixture.html");
  await expect.poll(() => !!disconnect).toBe(true);
  disconnect!("Connection interrupted");
  await page.waitForTimeout(150);
  await capture(page, "terminal-reconnecting");
  await expect(page.getByRole("status")).toHaveText(/Reconnecting/);
  await expect(page.getByRole("status")).toHaveCount(0, { timeout: 4000 });
});

test("switching output channels clears the previous channel selection", async ({ page }) => {
  await page.goto("/tests/output-scroll.fixture.html");
  const log = page.getByLabel("Output content", { exact: true });
  await log.press("ControlOrMeta+a");
  expect(await page.evaluate(() => getSelection()?.toString())).toContain("Build line");
  await page.getByRole("combobox", { name: "Output Channel" }).selectOption({ label: "Deploy" });
  await capture(page, "output-channel-selection");
  expect(await page.evaluate(() => getSelection()?.toString())).toBe("");
});
