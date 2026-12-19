import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, waitForWorkbench } from "./fixtures.ts";

test.setTimeout(90_000);

for (const preference of ["fontSize", "lineNumbers", "minimap"]) {
  test(`file editor applies ${preference} preference changes`, async ({ page }, testInfo) => {
    const root = testInfo.outputPath("files");
    await mkdir(root, { recursive: true });
    await writeFile(join(root, "after.txt"), Array.from({ length: 32 }, (_, index) =>
      `const item${index + 1} = "Editor preference preview";`).join("\n"));
    await page.goto("/");
    await waitForWorkbench(page);
    await page.evaluate(async (root) => (await import("/tests/editor-display.fixture.ts")).open(root), root);
    await expect(page.locator(".file-editor-monaco .view-lines")).toContainText("Editor preference preview", { timeout: 30_000 });
    await page.evaluate(async (preference) => {
      const value = preference === "fontSize" ? 22 : preference === "lineNumbers" ? "off" : false;
      (await import("/tests/editor-display.fixture.ts")).fileOptions({ [preference === "minimap" ? "minimap.enabled" : preference]: value });
    }, preference);
    await page.waitForTimeout(300);
    if (process.env.EDITOR_EVIDENCE) await page.screenshot({
      path: join(process.env.EDITOR_EVIDENCE, `${preference}-${process.env.EDITOR_BASELINE ? "before" : "after"}.png`),
    });
    const state = () => page.evaluate(async () => (await import("/tests/editor-display.fixture.ts")).fileState());
    const expected = preference === "fontSize" ? 22 : preference === "lineNumbers" ? 0 : false;
    await expect.poll(async () => (await state())[preference as "fontSize" | "lineNumbers" | "minimap"]).toBe(expected);
    await page.evaluate(async () => (await import("/tests/editor-display.fixture.ts")).fileOptions({}));
    const fallback = preference === "fontSize" ? 13 : preference === "lineNumbers" ? 1 : true;
    await expect.poll(async () => (await state())[preference as "fontSize" | "lineNumbers" | "minimap"]).toBe(fallback);
  });
}

test("saving with the status button returns typing focus to the editor", async ({ page }, testInfo) => {
  const root = testInfo.outputPath("files");
  await mkdir(root, { recursive: true });
  await writeFile(join(root, "after.txt"), "Ready to edit\n");
  await page.goto("/");
  await waitForWorkbench(page);
  await page.evaluate(async (root) => (await import("/tests/editor-display.fixture.ts")).open(root), root);
  await expect(page.locator(".file-editor-monaco .view-lines")).toContainText("Ready to edit", { timeout: 30_000 });
  const input = page.locator(".file-editor-monaco textarea.inputarea");
  await input.focus();
  await page.keyboard.type("First ");
  const save = page.locator(".file-editor-statusbar button");
  await expect(save).toBeVisible();
  await save.click();
  await expect(save).toHaveCount(0);
  await page.keyboard.type("Second ");
  if (process.env.EDITOR_EVIDENCE) await page.screenshot({
    path: join(process.env.EDITOR_EVIDENCE, `save-focus-${process.env.EDITOR_BASELINE ? "before" : "after"}.png`),
  });
  await expect(input).toBeFocused();
  await expect(page.locator(".file-editor-statusbar")).toContainText("Unsaved changes");
});
