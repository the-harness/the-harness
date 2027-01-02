import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import { expect, test as base } from "./component-fixtures.ts";
import type {} from "../../apps/web/tests/file-editor-initial-undo.fixture.ts";

const test = base.extend<{ root: string }>({
  root: async ({ page }, use) => {
    const artifacts = fileURLToPath(new URL("../../temp/artifacts/", import.meta.url));
    await mkdir(artifacts, { recursive: true });
    const root = await mkdtemp(join(artifacts, "file-editor-shared-model-"));
    try {
      await writeFile(join(root, "sample.txt"), "start");
      await page.goto("/tests/file-editor-initial-undo.fixture.html");
      await page.waitForFunction(() => window.fileEditorFixture !== undefined);
      await page.evaluate((root) => window.fileEditorFixture.openFile(root), root);
      await expect(paneLines(page)).toHaveText(["start"]);
      await use(root);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
});

function paneLines(page: Page) {
  return page.locator(".file-editor-monaco .view-line");
}

function editorState(page: Page) {
  return page.evaluate(() => window.fileEditorFixture.editorState());
}

function closePane(page: Page, index: number) {
  return page.evaluate((index) => window.fileEditorFixture.closePane(index), index);
}

test("split file editors share Undo and Redo while preserving pane selections", async ({
  page,
  root,
}) => {
  const lines = paneLines(page);
  const model = (await editorState(page)).models[0]!;
  await page.evaluate(() => window.fileEditorFixture.splitFile());
  await expect(lines).toHaveText(["start", "start"]);
  await page.evaluate(() => window.fileEditorFixture.selectTextInEachPane());
  expect((await editorState(page)).selections).toEqual(["s", "t"]);

  await lines.first().click();
  await page.keyboard.press("End");
  await page.keyboard.insertText("A");
  await page.evaluate(() => window.fileEditorFixture.pushUndoStop());
  await page.keyboard.insertText("B");
  await expect(lines).toHaveText(["startAB", "startAB"]);
  expect((await editorState(page)).selections).toEqual(["", "t"]);
  const edits = await page.evaluate(() => window.fileEditorFixture.takeModelEdits());
  expect(edits).toMatchObject([
    { previous: "start", changes: [{ rangeOffset: 5, rangeLength: 0, text: "A" }] },
    { previous: "startA", changes: [{ rangeOffset: 6, rangeLength: 0, text: "B" }] },
  ]);

  await lines.last().click();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(lines).toHaveText(["startA", "startA"]);
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect(lines).toHaveText(["startAB", "startAB"]);

  await closePane(page, 0);
  await expect(lines).toHaveText(["startAB"]);
  expect((await editorState(page)).models).toEqual([model]);
  await closePane(page, 0);
  await expect(lines).toHaveCount(0);
  const hidden = await editorState(page);
  expect(hidden.models).toEqual([model]);
  expect(hidden.documents).toMatchObject([{ text: "startAB" }]);

  await page.evaluate((root) => window.fileEditorFixture.openFile(root), root);
  await expect(lines).toHaveText(["startAB"]);
  expect((await editorState(page)).models).toEqual([model]);
  await lines.click();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(lines).toHaveText(["startA"]);
  await page.keyboard.press("ControlOrMeta+z");
  await expect(lines).toHaveText(["start"]);
  await closePane(page, 0);
  await expect(lines).toHaveCount(0);
  expect(await editorState(page)).toEqual({ models: [], selections: [], documents: [] });
});

test("a file editor model survives rename and is released with its owning scope", async ({
  page,
  root,
}) => {
  const before = await editorState(page);
  await page.evaluate((root) => window.fileEditorFixture.renameFile(root), root);
  await expect.poll(() => editorState(page)).toMatchObject({
    models: [{ uri: before.models[0]!.uri, language: "typescript" }],
    documents: [{ id: before.documents[0]!.id, name: "sample.ts" }],
  });

  const line = paneLines(page);
  await line.click();
  await page.keyboard.press("End");
  await page.keyboard.insertText("!");
  await expect(line).toHaveText("start!");
  await closePane(page, 0);
  await expect(line).toHaveCount(0);
  expect((await editorState(page)).models).toHaveLength(1);

  await page.evaluate(() => window.fileEditorFixture.disposeWorkbench());
  expect((await editorState(page)).models).toHaveLength(0);
});
