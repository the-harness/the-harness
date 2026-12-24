import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "./fixtures.ts";

const fixture = "/tests/file-editor-post-save.fixture.ts";
const baseline = process.env.EDITOR_POST_SAVE_BASELINE === "1";

function createFile() {
  const directory = fileURLToPath(new URL("../../temp/artifacts/editor-post-save-dec09/files/", import.meta.url));
  mkdirSync(directory, { recursive: true });
  const root = mkdtempSync(join(directory, "working-copy-"));
  const relativePath = "working-copy.txt";
  const path = join(root, relativePath);
  writeFileSync(path, "original");
  return { root, relativePath, path };
}

async function openFile(page: Page, root: string, relativePath: string) {
  await page.goto("/tests/file-editor-post-save.fixture.html");
  await page.evaluate(async ({ fixture, root, relativePath }) => (await import(fixture)).openFile(root, relativePath), { fixture, root, relativePath });
  await expect(page.locator(".file-editor-monaco .view-lines")).toContainText("original");
  let attempt = 0;
  await expect.poll(async () => {
    writeFileSync(join(root, "watch-ready.txt"), String(++attempt));
    return page.evaluate(async fixture => (await import(fixture)).watchReady(), fixture);
  }).toBe(true);
}

async function workingCopy(page: Page, path: string) {
  return page.evaluate(async ({ fixture, path }) => (await import(fixture)).workingCopy(path), { fixture, path });
}
async function observations(page: Page) {
  return page.evaluate(async fixture => (await import(fixture)).observations(), fixture);
}
async function evidence(page: Page, name: string) {
  if (process.env.EDITOR_POST_SAVE_EVIDENCE) await page.screenshot({ path: join(process.env.EDITOR_POST_SAVE_EVIDENCE, `${name}-${baseline ? "before" : "after"}.png`), animations: "disabled" });
}

for (const dirty of [false, true]) {
  test(`reconciles an immediate external edit after saving a ${dirty ? "dirty" : "clean"} working copy`, async ({ page }) => {
    const { root, relativePath, path } = createFile();
    try {
      await openFile(page, root, relativePath);
      await page.evaluate(async ({ fixture, path, dirty }) => {
        const f = await import(fixture);
        f.editFile(path, "saved in Harness");
        await f.saveFile(path);
        if (dirty) f.editFile(path, "continued draft");
      }, { fixture, path, dirty });
      expect(readFileSync(path, "utf8")).toBe("saved in Harness");
      const before = await observations(page);
      writeFileSync(path, "changed in another editor");
      await expect.poll(async () => (await observations(page)).events).toBeGreaterThan(before.events);
      expect((await observations(page)).lastEventDelay).toBeLessThan(500);
      await expect.poll(() => workingCopy(page, path)).toEqual({
        content: dirty ? "continued draft" : baseline ? "saved in Harness" : "changed in another editor",
        savedContent: !dirty && !baseline ? "changed in another editor" : "saved in Harness",
        externalChanged: dirty && !baseline,
      });
      expect(readFileSync(path, "utf8")).toBe("changed in another editor");
      await expect(page.locator(".file-editor-monaco .view-lines")).toContainText(dirty ? "continued draft" : baseline ? "saved in Harness" : "changed in another editor");
      if (dirty && !baseline) await expect(page.getByText("File changed on disk while you have unsaved edits.", { exact: true })).toBeVisible();
      await evidence(page, dirty ? "post-save-dirty" : "post-save-clean");
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
}

test("a save echo leaves a continued draft free of false external conflicts", async ({ page }) => {
  const { root, relativePath, path } = createFile();
  try {
    await openFile(page, root, relativePath);
    await page.evaluate(async ({ fixture, path }) => {
      const f = await import(fixture);
      f.editFile(path, "saved in Harness");
      await f.saveFile(path);
      f.editFile(path, "continued draft");
    }, { fixture, path });
    await expect.poll(async () => (await observations(page)).events).toBeGreaterThan(0);
    await expect.poll(() => workingCopy(page, path)).toEqual({ content: "continued draft", savedContent: "saved in Harness", externalChanged: false });
    expect(readFileSync(path, "utf8")).toBe("saved in Harness");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("reads a real external edit queued behind an in-flight save", async ({ page }) => {
  const { root, relativePath, path } = createFile();
  try {
    await openFile(page, root, relativePath);
    await page.evaluate(async ({ fixture, path }) => {
      const f = await import(fixture);
      f.editFile(path, "saved in Harness");
      f.startHeldSave(path);
    }, { fixture, path });
    await expect.poll(() => readFileSync(path, "utf8")).toBe("saved in Harness");
    const before = await observations(page);
    writeFileSync(path, "changed during save");
    await expect.poll(async () => (await observations(page)).events).toBeGreaterThan(before.events);
    expect((await observations(page)).reads).toBe(before.reads);
    await page.evaluate(async fixture => (await import(fixture)).finishSave(), fixture);
    await expect.poll(() => workingCopy(page, path)).toEqual({ content: "changed during save", savedContent: "changed during save", externalChanged: false });
    await expect(page.locator(".file-editor-monaco .view-lines")).toContainText("changed during save");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("does not start a queued watcher read after the editor service retires", async ({ page }) => {
  const { root, relativePath, path } = createFile();
  try {
    await openFile(page, root, relativePath);
    await page.evaluate(async ({ fixture, path }) => {
      const f = await import(fixture);
      f.editFile(path, "saved in Harness");
      f.startHeldSave(path);
    }, { fixture, path });
    await expect.poll(() => readFileSync(path, "utf8")).toBe("saved in Harness");
    const before = await observations(page);
    writeFileSync(path, "changed during save");
    await expect.poll(async () => (await observations(page)).events).toBeGreaterThan(before.events);
    await page.evaluate(async fixture => {
      const f = await import(fixture);
      f.retireEditor();
      await f.finishSave();
    }, fixture);
    expect((await observations(page)).reads).toBe(before.reads);
    expect(readFileSync(path, "utf8")).toBe("changed during save");
  } finally { rmSync(root, { recursive: true, force: true }); }
});
