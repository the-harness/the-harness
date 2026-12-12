import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseJsonFrame } from "../helpers/transport-frames.ts";
import { expect, test, waitForWorkbench, type Page } from "./fixtures.ts";

const fixture = "/tests/editor-ux.fixture.ts";
test.setTimeout(90_000);

async function prepare(page: Page, root: string, kind = "diff") {
  await mkdir(root, { recursive: true });
  await writeFile(join(root, "before.txt"), "Previous  content\nold line\n");
  await writeFile(join(root, "after.txt"), "Current  content\nnew line\n");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await waitForWorkbench(page);
  await page.evaluate(async ({ fixture, root, kind }) => (await import(fixture)).open(root, kind), { fixture, root, kind });
  await expect(page.locator(kind === "file" ? ".file-editor-monaco .lines-content > .view-lines" : ".modified-in-monaco-diff-editor .lines-content > .view-lines")).toContainText("Current", { timeout: 30_000 });
}

async function state(page: Page, root: string, side = "modified") {
  return page.evaluate(async ({ fixture, root, side }) => (await import(fixture)).state(root, side), { fixture, root, side });
}

async function reload(page: Page, root: string, side = "modified") {
  await page.evaluate(async ({ fixture, root, side }) => (await import(fixture)).reload(root, side), { fixture, root, side });
}

async function evidence(page: Page, name: string) {
  if (process.env.EDITOR_UX_EVIDENCE) await page.screenshot({ path: join(process.env.EDITOR_UX_EVIDENCE, `${name}.png`) });
}

for (const [preference, value] of [["fontFamily", "Courier New, monospace"], ["lineHeight", 31], ["renderWhitespace", "all"]] as const) {
  test(`text editors honor the ${preference} preference`, async ({ page }, testInfo) => {
    const root = testInfo.outputPath("files");
    await prepare(page, root, "file");
    await page.evaluate(async ({ fixture, preference, value }) => (await import(fixture)).configure({ [preference]: value }), { fixture, preference, value });
    await page.waitForTimeout(250);
    await evidence(page, `preference-${preference}`);
    await expect.poll(async () => (await state(page, root))[preference]).toBe(value);
    await page.evaluate(async ({ fixture, root }) => (await import(fixture)).open(root), { fixture, root });
    await expect(page.locator(".monaco-diff-editor")).toBeVisible();
    await expect.poll(async () => (await state(page, root))[preference]).toBe(value);
  });
}

test("comparison reports original-side read errors and offers recovery", async ({ page }, testInfo) => {
  const root = testInfo.outputPath("files");
  await prepare(page, root);
  await rm(join(root, "before.txt"));
  await reload(page, root, "original");
  await expect.poll(async () => Boolean((await state(page, root, "original")).error)).toBe(true);
  await evidence(page, "diff-original-error");
  const alert = page.locator(".diff-editor-banner[role='alert']");
  await expect(alert).toContainText("Original file");
  await page.setViewportSize({ width: 900, height: 700 });
  await page.evaluate(async (fixture) => (await import(fixture)).lightTheme(), fixture);
  expect(await alert.evaluate((banner) => banner.scrollWidth <= banner.clientWidth)).toBe(true);
  await expect(alert.getByRole("button", { name: "Retry", exact: true })).toBeInViewport();
  await evidence(page, "diff-original-error-light-narrow");
  await writeFile(join(root, "before.txt"), "Recovered original\n");
  await alert.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(page.locator(".original-in-monaco-diff-editor .view-lines")).toContainText("Recovered original");
});

for (const kind of ["binary", "tooLarge"] as const) {
  test(`comparison explains a ${kind} file after reloading`, async ({ page }, testInfo) => {
    const root = testInfo.outputPath("files");
    await prepare(page, root);
    await writeFile(join(root, "after.txt"), kind === "binary" ? Buffer.from([0, 1, 2, 3]) : "x".repeat(6 * 1024 * 1024));
    await reload(page, root);
    await expect.poll(async () => (await state(page, root))[kind]).toBe(true);
    await evidence(page, `diff-${kind}`);
    await expect(page.getByRole("status").filter({ hasText: kind === "binary" ? "binary file" : "too large" })).toBeVisible();
    await expect(page.locator(".diff-editor-monaco")).toBeHidden();
    await expect(page.locator(".diff-editor-placeholder").getByRole("button", { name: "Retry", exact: true })).toBeVisible();
    await writeFile(join(root, "after.txt"), "Recovered text comparison\n");
    await expect(page.locator(".modified-in-monaco-diff-editor .lines-content > .view-lines")).toContainText("Recovered text comparison");
  });
}

for (const kind of ["file", "diff"]) {
  test(`${kind} reload returns keyboard focus after dismissing recovery`, async ({ page }, testInfo) => {
    const root = testInfo.outputPath("files");
    await prepare(page, root, kind);
    const input = page.locator(kind === "file" ? ".file-editor-monaco" : ".modified-in-monaco-diff-editor").getByRole("textbox");
    await input.focus();
    await page.keyboard.insertText("Local edit ");
    await writeFile(join(root, "after.txt"), "External content\n");
    const button = page.locator(kind === "file" ? ".file-editor-banner" : ".diff-editor-banner").getByRole("button", { name: "Reload", exact: true });
    await expect(button).toBeVisible();
    await button.click();
    await expect.poll(async () => (await state(page, root)).content).toBe("External content\n");
    await evidence(page, `${kind}-reload-focus`);
    await expect(input).toBeFocused();
    await page.keyboard.insertText("Continue ");
    await expect.poll(async () => (await state(page, root)).content).toContain("Continue ");
  });
}

test("file recovery actions are disabled while a reload is pending", async ({ page }, testInfo) => {
  const root = testInfo.outputPath("files");
  const release = Promise.withResolvers<void>();
  let reads = 0;
  await page.routeWebSocket((url) => url.pathname === "/api/transport/ws", (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((raw) => {
      const frame = parseJsonFrame(raw);
      if (frame.route === "rpc:workspace.readFile" && frame.body?.root === root && frame.body.relativePath === "after.txt" && ++reads > 1) void release.promise.then(() => server.send(raw));
      else server.send(raw);
    });
  });
  try {
    await prepare(page, root, "file");
    await page.locator(".file-editor-monaco").getByRole("textbox").focus();
    await page.keyboard.insertText("Local edit ");
    await writeFile(join(root, "after.txt"), "External content\n");
    const banner = page.locator(".file-editor-banner");
    const button = banner.getByRole("button", { name: "Reload", exact: true });
    await expect(button).toBeVisible();
    await button.click();
    await expect.poll(async () => (await state(page, root)).loading).toBe(true);
    await evidence(page, "file-reload-pending");
    await expect(button).toBeDisabled();
    await expect(banner.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
    const other = page.getByRole("button", { name: "Open command palette", exact: true });
    await other.focus();
    release.resolve();
    await expect.poll(async () => (await state(page, root)).loading).toBe(false);
    await expect(other).toBeFocused();
  } finally { release.resolve(); }
});

test("a slow comparison reload exposes loading feedback", async ({ page }, testInfo) => {
  const root = testInfo.outputPath("files");
  const release = Promise.withResolvers<void>();
  let reads = 0;
  await page.routeWebSocket((url) => url.pathname === "/api/transport/ws", (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((raw) => {
      const frame = parseJsonFrame(raw);
      if (frame.route === "rpc:workspace.readFile" && frame.body?.root === root && frame.body.relativePath === "after.txt" && ++reads > 1) void release.promise.then(() => server.send(raw));
      else server.send(raw);
    });
  });
  try {
    await prepare(page, root);
    await reload(page, root);
    await expect.poll(async () => (await state(page, root)).loading).toBe(true);
    await page.waitForTimeout(300);
    await evidence(page, "diff-loading");
    const progress = page.getByRole("progressbar", { name: "Loading comparison", exact: true });
    await expect(progress).toBeVisible();
    await page.emulateMedia({ reducedMotion: "reduce" });
    expect(await progress.evaluate((element) => getComputedStyle(element, "::before").animationName)).toBe("none");
    release.resolve();
    await expect(page.getByRole("progressbar", { name: "Loading comparison", exact: true })).toHaveCount(0);
  } finally { release.resolve(); }
});

test("breakpoints beyond the current file reappear when lines are added", async ({ page }, testInfo) => {
  const root = testInfo.outputPath("files");
  await prepare(page, root, "file");
  await page.evaluate(async ({ fixture, root }) => (await import(fixture)).breakpoint(root, 8), { fixture, root });
  await expect(page.locator(".harness-breakpoint")).toHaveCount(0);
  const input = page.locator(".file-editor-monaco").getByRole("textbox");
  await input.focus();
  const mac = await page.evaluate(() => navigator.platform.includes("Mac"));
  await input.press(mac ? "Meta+ArrowDown" : "Control+End");
  await page.keyboard.insertText("\n\n\n\n\n\n\nBreakpoint line\n");
  await evidence(page, "breakpoint-reappears");
  await expect(page.locator(".harness-breakpoint")).toHaveCount(1);
  await input.press(mac ? "Meta+ArrowUp" : "Control+Home");
  await page.keyboard.insertText("\n");
  await expect.poll(() => page.evaluate(async (fixture) => (await import(fixture)).breakpointLines(), fixture)).toEqual([9]);
  await input.press("ControlOrMeta+z");
  await expect.poll(() => page.evaluate(async (fixture) => (await import(fixture)).breakpointLines(), fixture)).toEqual([8]);
});
