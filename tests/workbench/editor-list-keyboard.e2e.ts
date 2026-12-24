import { mkdirSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, waitForWorkbench, type Page, type TestInfo } from "./fixtures.ts";

const output = new URL("../../temp/artifacts/tab-overflow/", import.meta.url).pathname;
mkdirSync(output, { recursive: true });
const stage = process.env.EDITOR_LIST_STAGE ?? "after";
test.setTimeout(90_000);

async function openEditors(page: Page, testInfo: TestInfo, narrow = true) {
  const root = testInfo.outputPath("editor-list");
  await mkdir(root, { recursive: true });
  await writeFile(join(root, "alpha.txt"), "Alpha editor content");
  await writeFile(join(root, "beta.txt"), "Beta editor content");
  await page.goto("/");
  await waitForWorkbench(page);
  const workspace = await page.evaluate(async (root) =>
    (await import("/tests/workbench-workspace.fixture.ts")).createFileWorkspace(root), root);
  const explorer = page.getByRole("tree", { name: "Explorer", exact: true });
  await explorer.getByRole("treeitem", { name: "alpha.txt", exact: true }).click();
  await expect(page.getByRole("tab", { name: "alpha.txt", exact: true })).toBeVisible();
  await explorer.getByRole("treeitem", { name: "beta.txt", exact: true }).click();
  await expect(page.getByRole("tab", { name: "beta.txt", exact: true })).toBeVisible();
  if (narrow) await page.setViewportSize({ width: 390, height: 720 });
  return workspace;
}

async function cleanupWorkspace(page: Page, workspace: unknown) {
  await page.evaluate(async (created) =>
    (await import("/tests/workbench-workspace.fixture.ts")).removeFileWorkspace(created as any), workspace);
}

for (const key of ["Enter", "Space"]) {
  test(`editor list supports ${key} and keyboard selection in a narrow group`, async ({ page }, testInfo) => {
    const workspace = await openEditors(page, testInfo);
    try {
      const trigger = page.locator(".workbench-editor-list, .dv-tabs-overflow-dropdown-root");
      await trigger.focus();
      await page.keyboard.press(key);
      await page.screenshot({ path: `${output}keyboard-${key.toLowerCase()}-${stage}.png`, animations: "disabled" });
      await expect(trigger).toHaveRole("button");
      await expect(trigger).toHaveAccessibleName("Open editors");
      const menu = page.getByRole("menu", { name: "Open editors", exact: true });
      await expect(menu).toBeVisible();
      await expect(menu.getByRole("menuitemradio")).toHaveCount(3);
      await page.keyboard.press("End");
      await expect(menu.getByRole("menuitemradio", { name: "beta.txt", exact: true })).toBeFocused();
      await page.keyboard.press("ArrowUp");
      await page.keyboard.press("Enter");
      await expect(menu).toBeHidden();
      await expect(page.getByRole("tab", { name: "alpha.txt", exact: true })).toHaveAttribute("aria-selected", "true");
    } finally {
      await cleanupWorkspace(page, workspace);
    }
  });
}

test("editor list preserves pointer selection and Escape focus", async ({ page }, testInfo) => {
  const workspace = await openEditors(page, testInfo);
  try {
    const trigger = page.getByRole("button", { name: "Open editors", exact: true });
    await trigger.click();
    const menu = page.getByRole("menu", { name: "Open editors", exact: true });
    await menu.getByRole("menuitemradio", { name: "alpha.txt", exact: true }).click();
    await expect(page.getByRole("tab", { name: "alpha.txt", exact: true })).toHaveAttribute("aria-selected", "true");
    await trigger.click();
    await expect(menu.getByRole("menuitemradio", { name: "alpha.txt", exact: true })).toHaveAttribute("aria-checked", "true");
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await expect(trigger).toBeFocused();
  } finally {
    await cleanupWorkspace(page, workspace);
  }
});

test("Tab reaches the editor list from the selected tab close control", async ({ page }, testInfo) => {
  const workspace = await openEditors(page, testInfo);
  try {
    await page.getByRole("button", { name: "Close beta.txt", exact: true }).focus();
    await page.keyboard.press("Tab");
    await expect(page.getByRole("button", { name: "Open editors", exact: true })).toBeFocused();
  } finally {
    await cleanupWorkspace(page, workspace);
  }
});

test("wide groups retain the editor list and separate groups have separate entries", async ({ page }, testInfo) => {
  const workspace = await openEditors(page, testInfo, false);
  try {
    await page.evaluate(async () => {
      (await import("/tests/editor-list.fixture.ts")).moveTabToNewGroup("alpha.txt");
    });
    const trigger = page.getByRole("button", { name: "Open editors", exact: true });
    await expect(trigger).toHaveCount(1);
    await trigger.click();
    const menu = page.getByRole("menu", { name: "Open editors", exact: true });
    await expect(menu.getByRole("menuitemradio")).toHaveCount(2);
    await expect(menu.getByRole("menuitemradio", { name: "alpha.txt", exact: true })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Close beta.txt", exact: true }).click();
    await expect(trigger).toHaveCount(0);
  } finally {
    await cleanupWorkspace(page, workspace);
  }
});
