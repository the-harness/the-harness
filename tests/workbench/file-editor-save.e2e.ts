import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "./fixtures.ts";

const fixture = "/tests/file-editor-save.fixture.ts";
const baseline = process.env.EDITOR_SAVE_BASELINE === "1";

function createFile() {
  const directory = fileURLToPath(new URL("../../temp/artifacts/editor-save-dec09/files/", import.meta.url));
  mkdirSync(directory, { recursive: true });
  const root = mkdtempSync(join(directory, "working-copy-"));
  const relativePath = "working-copy.txt";
  const path = join(root, relativePath);
  writeFileSync(path, "original");
  return { root, relativePath, path };
}

async function openFile(page: Page, root: string, relativePath: string, options: { hold?: boolean; readError?: string } = {}) {
  await page.goto("/tests/file-editor-save.fixture.html");
  await page.evaluate(async ({ fixture, root, relativePath, options }) => (await import(fixture)).openFile(root, relativePath, options), { fixture, root, relativePath, options });
  if (options.readError) await expect(page.getByText(options.readError, { exact: true })).toBeVisible();
  else await expect(page.locator(".file-editor-monaco")).toBeVisible();
}

async function loadedVersion(page: Page) {
  return page.evaluate(async fixture => (await import(fixture)).loadedVersion(), fixture);
}
async function saveFile(page: Page, path: string) {
  return page.evaluate(async ({ fixture, path }) => (await import(fixture)).saveFile(path), { fixture, path });
}
async function evidence(page: Page, name: string) {
  if (process.env.EDITOR_SAVE_EVIDENCE) await page.screenshot({ path: join(process.env.EDITOR_SAVE_EVIDENCE, `${name}-${baseline ? "before" : "after"}.png`), animations: "disabled" });
}

async function waitForWatcher(page: Page, root: string) {
  let attempt = 0;
  await expect.poll(async () => {
    writeFileSync(join(root, "watch-ready.txt"), String(++attempt));
    return page.evaluate(async fixture => (await import(fixture)).watchReady(), fixture);
  }).toBe(true);
}

test("uses a zero disk timestamp to guard a stale working copy", async ({ page }) => {
  const { root, relativePath, path } = createFile();
  try {
    utimesSync(path, 0, 0);
    await openFile(page, root, relativePath);
    expect(await loadedVersion(page)).toBe(0);
    await page.evaluate(async ({ fixture, path }) => (await import(fixture)).editFile(path, "unsaved working copy"), { fixture, path });
    writeFileSync(path, "new disk content");
    const editor = page.locator(".file-editor-monaco").getByRole("textbox");
    await editor.focus();
    await editor.press("ControlOrMeta+s");
    await expect.poll(() => readFileSync(path, "utf8")).toBe(baseline ? "unsaved working copy" : "new disk content");
    if (baseline) {
      await expect.poll(() => page.evaluate(async ({ fixture, path }) => (await import(fixture)).workingCopy(path), { fixture, path })).toEqual({ content: "unsaved working copy", savedContent: "unsaved working copy", externalChanged: false });
    } else await expect(page.getByText("File has been modified on disk", { exact: true })).toBeVisible();
    await evidence(page, "epoch-save-version");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("preserves the native stale-version rejection and unsaved working copy", async ({ page }) => {
  const { root, relativePath, path } = createFile();
  try {
    await openFile(page, root, relativePath);
    await loadedVersion(page);
    await page.evaluate(async ({ fixture, path }) => (await import(fixture)).editFile(path, "unsaved draft"), { fixture, path });
    writeFileSync(path, "newer disk content");
    expect(await saveFile(page, path)).toBe("File has been modified on disk");
    expect(readFileSync(path, "utf8")).toBe("newer disk content");
    const copy = await page.evaluate(async ({ fixture, path }) => (await import(fixture)).workingCopy(path), { fixture, path });
    expect(copy.content).toBe("unsaved draft");
    expect(copy.savedContent).toBe("original");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("rejects a save while the editor's initial read is pending", async ({ page }) => {
  const { root, relativePath, path } = createFile();
  try {
    await openFile(page, root, relativePath, { hold: true });
    expect(await saveFile(page, path)).toBe("The file is still loading");
    expect(readFileSync(path, "utf8")).toBe("original");
    await page.evaluate(async fixture => (await import(fixture)).releaseRead(), fixture);
    expect(await loadedVersion(page)).toBeGreaterThan(0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("keeps the disk file intact when the native editor receives Save during its first read", async ({ page }) => {
  const { root, relativePath, path } = createFile();
  try {
    await openFile(page, root, relativePath, { hold: true });
    const editor = page.locator(".file-editor-monaco");
    await editor.getByRole("textbox").focus();
    await page.keyboard.press("ControlOrMeta+s");
    await expect(page.getByText("The file is still loading", { exact: true })).toBeVisible();
    expect(await page.evaluate(async fixture => (await import(fixture)).writeCount(), fixture)).toBe(0);
    expect(readFileSync(path, "utf8")).toBe("original");
    await page.evaluate(async fixture => (await import(fixture)).releaseRead(), fixture);
    await expect(editor.locator(".view-lines")).toContainText("original");
    await editor.getByRole("textbox").focus();
    await page.keyboard.press("End");
    await page.keyboard.insertText("!");
    await page.keyboard.press("ControlOrMeta+s");
    await expect.poll(() => readFileSync(path, "utf8")).toBe("original!");
    expect(await page.evaluate(async fixture => (await import(fixture)).writeCount(), fixture)).toBe(1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("notifies the dirty working copy of an external edit following a failed save", async ({ page }) => {
  const { root, relativePath, path } = createFile();
  try {
    await page.clock.setFixedTime(new Date("2026-01-01T00:00:00Z"));
    await openFile(page, root, relativePath);
    await loadedVersion(page);
    await waitForWatcher(page, root);
    await page.evaluate(async ({ fixture, path }) => {
      const f = await import(fixture);
      f.editFile(path, "unsaved");
      f.failWrite("Save failed");
    }, { fixture, path });
    expect(await saveFile(page, path)).toBe("Save failed");
    writeFileSync(path, "other editor");
    if (baseline) await page.waitForTimeout(800);
    await expect.poll(() => page.evaluate(async ({ fixture, path }) => (await import(fixture)).workingCopy(path), { fixture, path })).toEqual({ content: "unsaved", savedContent: "original", externalChanged: !baseline });
    await evidence(page, "failed-save-external-change");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("requires a successful read before saving an epoch-time file", async ({ page }) => {
  const { root, relativePath, path } = createFile();
  const readError = "Workspace read failed";
  try {
    utimesSync(path, 0, 0);
    await openFile(page, root, relativePath, { readError });
    await loadedVersion(page);
    expect(await saveFile(page, path)).toBe("The file has not loaded");
    expect(readFileSync(path, "utf8")).toBe("original");
    await page.evaluate(async ({ fixture, path }) => {
      const f = await import(fixture);
      f.failRead();
      await f.reloadFile(path);
      f.editFile(path, "unsaved working copy");
      f.failRead("Workspace read failed");
      await f.reloadFile(path);
    }, { fixture, path });
    expect(await saveFile(page, path)).toBeUndefined();
    expect(readFileSync(path, "utf8")).toBe("unsaved working copy");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
