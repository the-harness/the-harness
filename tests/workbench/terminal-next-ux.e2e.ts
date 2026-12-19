import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "./fixtures.ts";
import { mockTerminalTransport } from "./terminal-transport.ts";

test.use({ webServerFromWorkspaceRoot: true });
const evidence = process.env.HARNESS_NEXT_TERMINAL_EVIDENCE;
const sharp: typeof import("../../apps/web/node_modules/sharp").default = createRequire(new URL("../../apps/web/package.json", import.meta.url))("sharp");
const shell = { id: "next-shell", title: "Build shell", cwd: "/workspace", pid: 1, cols: 80, rows: 24, exited: false, exitCode: null };
async function capture(page: Page, name: string) {
  if (!evidence) return;
  mkdirSync(evidence, { recursive: true });
  await page.screenshot({ path: `${evidence}/${name}.png`, animations: "disabled" });
}
async function openTerminal(page: Page, options: { exited?: boolean; data?: string } = {}) {
  await page.setViewportSize({ width: 900, height: 420 });
  let append!: (data: string) => void;
  await mockTerminalTransport(page, {
    list: () => [{ ...shell, exited: !!options.exited, exitCode: options.exited ? 0 : null }],
    onStream: (write) => { append = write; if (options.data) write(options.data); },
  });
  await page.goto("/tests/terminal-exit.fixture.html");
  const input = page.locator(".xterm-helper-textarea:visible");
  await expect(input).toBeVisible({ timeout: 15000 });
  await expect.poll(() => !!append).toBe(true);
  return { input, append: (data: string) => append(data) };
}

test("terminal tab sash can collapse from its minimum text width with the keyboard", async ({ page }) => {
  await openTerminal(page);
  const sash = page.getByRole("separator", { name: "Resize terminal tabs" });
  await sash.focus();
  for (let index = 0; index < 8; index++) await sash.press("ArrowRight");
  await capture(page, "terminal-keyboard-collapse");
  await expect(sash).toHaveAttribute("aria-valuenow", "46");
});

test("exited terminal buffers reflow when their panel grows and shrinks", async ({ page }) => {
  await openTerminal(page, { exited: true, data: `${"A retained build result. ".repeat(7)}\r\n` });
  const columns = () => page.locator(".xterm-screen:visible").evaluate((element) => element.getBoundingClientRect().width);
  const before = await columns();
  await page.setViewportSize({ width: 500, height: 420 });
  await page.waitForTimeout(150);
  await capture(page, "terminal-exited-resize");
  expect(await columns()).toBeLessThan(before - 100);
  expect(await columns()).toBeLessThan(380);
});

test("live terminal output preserves the current Find result", async ({ page }) => {
  const { input, append } = await openTerminal(page, { data: "FIRST TARGET\r\nSECOND TARGET\r\n" });
  await input.press("ControlOrMeta+f");
  await page.getByRole("textbox", { name: "Find in terminal" }).fill("TARGET");
  await page.waitForTimeout(150);
  const selection = async () => sharp(await page.locator(".xterm-screen:visible").screenshot()).extract({ left: 0, top: 0, width: 200, height: 50 }).raw().toBuffer();
  const before = await selection();
  append("Build still running\r\n");
  await page.waitForTimeout(150);
  await capture(page, "terminal-find-live-selection");
  expect((await selection()).equals(before)).toBe(true);
});

test("terminal ANSI text keeps readable contrast on the light theme", async ({ page }) => {
  await page.addInitScript(() => document.addEventListener("DOMContentLoaded", () => document.documentElement.dataset.theme = "light"));
  await openTerminal(page, { data: "\x1b[37mMMMMMMMMMMMMMMMM\x1b[0m\r\n" });
  await page.waitForTimeout(150);
  await capture(page, "terminal-light-ansi");
  const image = await sharp(await page.locator(".xterm-screen:visible").screenshot()).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const { data, info } = image;
  const colors = new Map<number, number>();
  for (let y = 20; y < 29; y++) for (let x = 8; x < 100; x++) {
    const offset = (y * info.width + x) * info.channels;
    if (data[offset] === data[offset + 1] && data[offset] === data[offset + 2] && data[offset]! < 250) {
      colors.set(data[offset]!, (colors.get(data[offset]!) ?? 0) + 1);
    }
  }
  const foreground = [...colors].sort((a, b) => b[1] - a[1])[0]?.[0];
  expect(foreground).toBeDefined();
  const normalized = foreground! / 255;
  const luminance = normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
  expect(1.05 / (luminance + 0.05)).toBeGreaterThanOrEqual(4.5);
});
