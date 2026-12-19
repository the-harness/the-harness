import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseJsonFrame } from "../helpers/transport-frames.ts";
import { expect, test, waitForWorkbench, type Page } from "./fixtures.ts";

const fixture = "/tests/editor-recovery.fixture.ts";
test.setTimeout(90_000);

async function state(page: Page, root: string) {
  return page.evaluate(async ({ fixture, root }) => (await import(fixture)).state(root), { fixture, root });
}

async function open(page: Page, root: string, kind = "diff") {
  await page.setViewportSize({ width: 1920, height: 900 });
  await page.goto("/");
  await waitForWorkbench(page);
  await page.evaluate(async ({ fixture, root, kind }) => (await import(fixture)).open(root, kind), { fixture, root, kind });
  if (kind !== "file") {
    await expect(page.locator(".monaco-diff-editor")).toBeVisible();
    await page.evaluate(async (fixture) => (await import(fixture)).ready(), fixture);
  }
}

async function evidence(page: Page, name: string) {
  if (!process.env.EDITOR_RECOVERY_EVIDENCE) return;
  await page.screenshot({ path: join(process.env.EDITOR_RECOVERY_EVIDENCE, `${name}-${process.env.EDITOR_BASELINE ? "before" : "after"}.png`) });
}

async function files(root: string) {
  await mkdir(root, { recursive: true });
  await writeFile(join(root, "before.txt"), "Previous content\nold selection\n");
  await writeFile(join(root, "after.txt"), `Current content\nselect this text\n${"Long review line ".repeat(90)}\n`);
}

for (const preference of ["fontSize", "wordWrap"]) {
  test(`diff editor honors the general ${preference} preference`, async ({ page }, testInfo) => {
    const root = testInfo.outputPath("files");
    await files(root);
    await open(page, root);
    await expect(page.locator(".monaco-diff-editor")).toBeVisible();
    await page.evaluate(async ({ fixture, preference }) => (await import(fixture)).configure({ [preference]: preference === "fontSize" ? 23 : "on" }), { fixture, preference });
    await page.waitForTimeout(250);
    await evidence(page, `diff-${preference}`);
    if (process.env.EDITOR_BASELINE) {
      expect((await state(page, root))[preference === "fontSize" ? "fontSize" : "wrapping"]).toBe(preference === "fontSize" ? 13 : false);
      return;
    }
    await expect.poll(async () => (await state(page, root))[preference === "fontSize" ? "fontSize" : "wrapping"]).toBe(preference === "fontSize" ? 23 : true);
  });
}

test("diff reload prevents typing until the disk content arrives", async ({ page }, testInfo) => {
  const root = testInfo.outputPath("files");
  await files(root);
  const release = Promise.withResolvers<void>();
  let reads = 0;
  await page.routeWebSocket((url) => url.pathname === "/api/transport/ws", (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((raw) => {
      const frame = parseJsonFrame(raw);
      if (frame.route === "rpc:fs.read" && frame.body?.path?.path === join(root, "after.txt") && ++reads > 1) {
        void release.promise.then(() => server.send(raw));
      } else server.send(raw);
    });
  });
  try {
    await open(page, root);
    const input = page.locator(".modified-in-monaco-diff-editor").getByRole("textbox");
    await input.focus();
    await page.evaluate(async ({ fixture, root }) => (await import(fixture)).reload(root), { fixture, root });
    await expect.poll(async () => (await state(page, root)).loading).toBe(true);
    await page.keyboard.insertText("Lost local edit");
    await evidence(page, "diff-loading");
    if (process.env.EDITOR_BASELINE) {
      expect((await state(page, root)).text).toContain("Lost local edit");
      return;
    }
    await expect.poll(async () => (await state(page, root)).readOnly).toBe(true);
    expect((await state(page, root)).text).not.toContain("Lost local edit");
  } finally { release.resolve(); }
});

for (const scenario of ["changed", "deleted"]) {
  test(`diff exposes recovery when its modified file is ${scenario} on disk`, async ({ page }, testInfo) => {
    const root = testInfo.outputPath("files");
    await files(root);
    await open(page, root);
    const input = page.locator(".modified-in-monaco-diff-editor").getByRole("textbox");
    await input.focus();
    await page.keyboard.insertText("Local edit ");
    if (scenario === "changed") await writeFile(join(root, "after.txt"), "External content\n");
    else await rm(join(root, "after.txt"));
    await expect.poll(async () => (await state(page, root))[scenario === "changed" ? "externalChanged" : "externalDeleted"]).toBe(true);
    await evidence(page, `diff-${scenario}`);
    if (process.env.EDITOR_BASELINE) {
      await expect(page.locator(".diff-editor-banner")).toHaveCount(0);
      return;
    }
    if (scenario === "changed") {
      await expect(page.getByText("File changed on disk while you have unsaved edits.", { exact: true })).toBeVisible();
      await page.getByRole("button", { name: "Reload", exact: true }).click();
      await expect.poll(async () => (await state(page, root)).text).toBe("External content\n");
    } else {
      await expect(page.getByText("File was deleted on disk.", { exact: true })).toBeVisible();
      await page.locator(".diff-editor-banner").getByRole("button", { name: "Save", exact: true }).click();
      await expect.poll(async () => readFile(join(root, "after.txt"), "utf8").catch(() => "")).toContain("Local edit ");
    }
  });
}

for (const scenario of ["focus", "selection"]) {
  test(`extension diff open applies ${scenario} to the modified editor`, async ({ page }, testInfo) => {
    const root = testInfo.outputPath("files");
    await files(root);
    await open(page, root, "compat");
    await expect(page.locator(".monaco-diff-editor")).toBeVisible();
    await evidence(page, `diff-${scenario}`);
    if (process.env.EDITOR_BASELINE) {
      expect((await state(page, root))[scenario === "focus" ? "focused" : "selected"]).toBe(scenario === "focus" ? false : "");
      return;
    }
    await expect.poll(async () => (await state(page, root))[scenario === "focus" ? "focused" : "selected"]).toBe(scenario === "focus" ? true : "select");
  });
}

test("a failed text file read can be retried without reopening the tab", async ({ page }, testInfo) => {
  const root = testInfo.outputPath("files");
  await mkdir(root, { recursive: true });
  await open(page, root, "file");
  await expect(page.locator(".file-editor-placeholder.is-error")).toBeVisible();
  await writeFile(join(root, "after.txt"), "Recovered file content\n");
  await evidence(page, "file-retry");
  if (process.env.EDITOR_BASELINE) {
    await expect(page.getByRole("button", { name: "Retry", exact: true })).toHaveCount(0);
    return;
  }
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(page.locator(".file-editor-monaco .view-lines")).toContainText("Recovered file content");
});

test("a failed comparison reload shows its error and can be retried", async ({ page }, testInfo) => {
  const root = testInfo.outputPath("files");
  await files(root);
  await open(page, root);
  await rm(join(root, "after.txt"));
  await page.evaluate(async ({ fixture, root }) => (await import(fixture)).reload(root), { fixture, root });
  await expect.poll(async () => (await state(page, root)).loading).toBe(false);
  await evidence(page, "diff-retry");
  if (process.env.EDITOR_BASELINE) {
    await expect(page.locator(".diff-editor-banner[role='alert']")).toHaveCount(0);
    return;
  }
  await expect(page.locator(".diff-editor-banner[role='alert']")).toContainText("ENOENT");
  await page.setViewportSize({ width: 900, height: 900 });
  expect(await page.locator(".diff-editor-banner").evaluate((banner) => banner.scrollWidth <= banner.clientWidth)).toBe(true);
  await expect(page.getByRole("button", { name: "Retry", exact: true })).toBeInViewport();
  await writeFile(join(root, "after.txt"), "Recovered comparison content\n");
  await page.getByRole("button", { name: "Retry", exact: true }).click({ timeout: 2000 }).catch(() => {});
  await expect.poll(async () => (await state(page, root)).text).toBe("Recovered comparison content\n");
});

test("saving a still-loading file never replaces its disk contents with an empty buffer", async ({ page }, testInfo) => {
  const root = testInfo.outputPath("files");
  await files(root);
  const disk = await readFile(join(root, "after.txt"), "utf8");
  const release = Promise.withResolvers<void>();
  const writes: unknown[] = [];
  await page.routeWebSocket((url) => url.pathname === "/api/transport/ws", (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((raw) => {
      const frame = parseJsonFrame(raw);
      if (frame.route === "rpc:fs.read" && frame.body?.path?.path === join(root, "after.txt")) void release.promise.then(() => server.send(raw));
      else {
        if (frame.route === "rpc:fs.write" && typeof frame.body?.path?.path === "string" && frame.body.path.path.startsWith(root)) writes.push(frame.body);
        server.send(raw);
      }
    });
  });
  try {
    await open(page, root, "file");
    const input = page.locator(".file-editor-monaco").getByRole("textbox");
    await input.focus();
    await input.press("ControlOrMeta+s");
    await page.waitForTimeout(350);
    release.resolve();
    await expect.poll(async () => (await state(page, root)).loading).toBe(false);
    await evidence(page, "file-save-loading");
    if (process.env.EDITOR_BASELINE) {
      expect(writes).toHaveLength(1);
      expect(await readFile(join(root, "after.txt"), "utf8")).toBe("");
      return;
    }
    expect(writes).toEqual([]);
    expect(await readFile(join(root, "after.txt"), "utf8")).toBe(disk);
  } finally { release.resolve(); }
});

test("a comparison opened with preserveFocus returns without mounting its inactive editor", async ({ page }, testInfo) => {
  test.setTimeout(20_000);
  const root = testInfo.outputPath("files");
  await files(root);
  const release = Promise.withResolvers<void>();
  await page.route(/\/packages\/ui-editor\/src\/components\/DiffEditorView\.vue(?:\?|$)/, (route) =>
    release.promise.then(() => route.continue()).catch(() => {}),
  );
  try {
    await page.goto("/");
    await waitForWorkbench(page);
    await page.evaluate(async ({ fixture, root }) => (await import(fixture)).preparePreservedDiff(root), { fixture, root });
    await expect(page.getByRole("tab", { name: "after.txt", exact: true })).toHaveAttribute("aria-selected", "true");
    expect(await page.evaluate(async ({ fixture, root }) => (await import(fixture)).preservedDiff(root), { fixture, root })).toBe(true);
    await expect(page.locator(".monaco-diff-editor")).toHaveCount(0);
    await expect(page.getByRole("tab", { name: "Background comparison", exact: true })).toHaveAttribute("aria-selected", "false");
    await expect(page.getByRole("tab", { name: "after.txt", exact: true })).toHaveAttribute("aria-selected", "true");
  } finally { release.resolve(); }
});
