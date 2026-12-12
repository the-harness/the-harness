import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "./fixtures.ts";
import { observeTerminalTransport, openWorkbenchTerminals } from "./terminal-transport.ts";
import { parseJsonFrame } from "../helpers/transport-frames.ts";

const sharp = createRequire(new URL("../../apps/web/package.json", import.meta.url))("sharp");
const evidence = process.env.HARNESS_TERMINAL_LIVE_EVIDENCE;
async function capture(page: Page, name: string) {
  if (!evidence) return;
  mkdirSync(evidence, { recursive: true });
  await page.screenshot({ path: `${evidence}/${name}.png`, animations: "disabled" });
}

test("real terminal output uses contributed terminal background and ANSI colors", async ({ page, request, server }) => {
  const terminals = await openWorkbenchTerminals(server, request);
  const title = `Theme PTY ${crypto.randomUUID()}`;
  const { id } = await terminals.create({ title, shell: "/bin/sh", args: ["-s"] });
  let output = "";
  observeTerminalTransport(page, { event(terminalId, event) {
    if (terminalId === id && (event.type === "snapshot" || event.type === "data")) output += event.data;
  } });
  try {
    await page.addInitScript(() => document.addEventListener("DOMContentLoaded", () => {
      document.documentElement.style.setProperty("--vscode-terminal-background", "#172629");
      document.documentElement.style.setProperty("--vscode-terminal-ansiRed", "#ff40c0");
    }));
    await page.goto("/tests/terminal-exit.fixture.html");
    await page.getByRole("button", { name: title, exact: true }).click();
    const input = page.locator(".xterm-helper-textarea:visible");
    await expect(input).toBeVisible();
    await input.pressSequentially("printf '\\033[31mTERMINAL_THEME_COLOR\\033[0m\\n'\n");
    await expect.poll(() => output).toContain("\u001b[31mTERMINAL_THEME_COLOR");
    await capture(page, "terminal-contributed-colors");
    const { data, info } = await sharp(await page.locator(".xterm-screen:visible").screenshot()).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    let backgroundPixels = 0;
    let ansiPixels = 0;
    for (let offset = 0; offset < data.length; offset += info.channels) {
      if (data[offset] === 23 && data[offset + 1] === 38 && data[offset + 2] === 41) backgroundPixels++;
      if (data[offset] > 180 && data[offset + 1] < 130 && data[offset + 2] > 140) ansiPixels++;
    }
    expect(backgroundPixels).toBeGreaterThan(10000);
    expect(ansiPixels).toBeGreaterThan(20);
  } finally {
    await terminals.kill(id);
    terminals.close();
  }
});

test("alternate terminal copy failures show feedback without an unhandled clipboard rejection", async ({ page, request, server }) => {
  const terminals = await openWorkbenchTerminals(server, request);
  const title = `Copy PTY ${crypto.randomUUID()}`;
  const { id } = await terminals.create({ title, shell: "/bin/sh", args: ["-s"] });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await terminals.write(id, "printf 'COPY_REAL_PTY_OUTPUT\\n'\n");
    await page.goto("/tests/terminal-exit.fixture.html");
    await page.getByRole("button", { name: title, exact: true }).click();
    const input = page.locator(".xterm-helper-textarea:visible");
    await expect(input).toBeVisible();
    await page.locator(".xterm-screen:visible").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Select All", exact: true }).click();
    await page.evaluate(() => {
      Object.defineProperty(navigator.clipboard, "writeText", { configurable: true, value: async () => {
        throw new DOMException("Clipboard permission denied", "NotAllowedError");
      } });
    });
    await input.focus();
    const usesMetaKey = await page.evaluate(() => /Mac|iPhone|iPad|iPod/.test(navigator.platform));
    await input.press(usesMetaKey ? "Control+c" : "Meta+c");
    await page.waitForTimeout(100);
    await capture(page, "terminal-copy-failure");
    await expect(page.getByRole("alert")).toContainText("Clipboard permission denied");
    expect(errors).toEqual([]);
  } finally {
    await terminals.kill(id);
    terminals.close();
  }
});

test("native terminal copy uses the browser clipboard event once", async ({ page, context, request, server }) => {
  const terminals = await openWorkbenchTerminals(server, request);
  const title = `Native copy PTY ${crypto.randomUUID()}`;
  const { id } = await terminals.create({ title, shell: "/bin/sh", args: ["-s"] });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await terminals.write(id, "printf 'NATIVE_COPY_REAL_PTY_OUTPUT\\n'\n");
    await page.goto("/tests/terminal-exit.fixture.html");
    await page.getByRole("button", { name: title, exact: true }).click();
    const input = page.locator(".xterm-helper-textarea:visible");
    await expect(input).toBeVisible();
    await page.locator(".xterm-screen:visible").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Select All", exact: true }).click();
    await page.evaluate(() => {
      document.body.dataset.clipboardApiWrites = "0";
      Object.defineProperty(navigator.clipboard, "writeText", { configurable: true, value: async () => {
        document.body.dataset.clipboardApiWrites = String(Number(document.body.dataset.clipboardApiWrites) + 1);
        throw new DOMException("Clipboard API unavailable", "NotAllowedError");
      } });
    });
    await input.focus();
    await input.press("ControlOrMeta+c");
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain("NATIVE_COPY_REAL_PTY_OUTPUT");
    await capture(page, "terminal-native-copy");
    await expect(page.locator("body")).toHaveAttribute("data-clipboard-api-writes", "0");
    await expect(page.getByRole("alert")).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    await terminals.kill(id);
    terminals.close();
  }
});

test("rejected input to an exited real PTY reports its failure while the exit event is delayed", async ({ page, request, server }) => {
  const terminals = await openWorkbenchTerminals(server, request);
  const title = `Input PTY ${crypto.randomUUID()}`;
  const { id } = await terminals.create({ title, shell: "/bin/sh", args: ["-s"] });
  let exitReceived = false;
  await page.routeWebSocket("**/api/transport/ws", (socket) => {
    const backend = socket.connectToServer();
    const streams = new Set<string>();
    socket.onMessage((raw) => {
      const frame = parseJsonFrame(raw);
      if (frame.type === "stream:open" && frame.route === "stream:terminal.events" && frame.body.id === id) streams.add(frame.id);
      backend.send(raw);
    });
    backend.onMessage((raw) => {
      const frame = parseJsonFrame(raw);
      if (frame.type === "stream:data" && streams.has(frame.id) && frame.data.type === "exit") {
        exitReceived = true;
        return;
      }
      socket.send(raw);
    });
  });
  try {
    await page.goto("/tests/terminal-exit.fixture.html");
    await page.getByRole("button", { name: title, exact: true }).click();
    const input = page.locator(".xterm-helper-textarea:visible");
    await expect(input).toBeVisible();
    await terminals.write(id, "exit\n");
    await expect.poll(() => exitReceived).toBe(true);
    await input.press("x");
    await page.waitForTimeout(100);
    await capture(page, "terminal-input-failure");
    await expect(page.getByRole("alert")).toContainText("Terminal is not running");
  } finally {
    await terminals.kill(id);
    terminals.close();
  }
});
