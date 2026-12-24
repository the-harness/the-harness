import { mkdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type Page } from "./fixtures.ts";

test("Explorer paints all four edges of the focused workspace row", async ({ page }, testInfo) => {
  const root = testInfo.outputPath("explorer-project");
  await mkdir(root, { recursive: true });
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/");
  await page.getByRole("button", { name: "Files", exact: true }).click();
  const { workspace, sidebarLocation } = await page.evaluate(async (root) => {
    const preferences = await import("/tests/workbench-preferences.fixture.ts");
    return {
      sidebarLocation: preferences.readPreferences().sidebarLocation,
      workspace: (await import("/tests/workbench-workspace.fixture.ts")).createFileWorkspace(root),
    };
  }, root);

  try {
    const tree = page.getByRole("tree", { name: "Explorer", exact: true });
    const row = tree.getByRole("treeitem", { name: /^explorer-project\b/ });
    for (const primarySide of ["left", "right"] as const) {
      await page.evaluate(
        async (side) =>
          (await import("/tests/workbench-preferences.fixture.ts")).setSidebarLocation(side),
        primarySide,
      );
      await row.click();
      await expect(tree).toBeFocused();
      await expect(row).toHaveAttribute("aria-selected", "true");

      const bounds = (await row.boundingBox())!;
      const dividerOnLeft = primarySide === "left";
      const screenshot = await page.screenshot({
        clip: { ...bounds, x: bounds.x - Number(dividerOnLeft), width: bounds.width + 1 },
        scale: "css",
      });
      const pixels = await page.evaluate(async ({ source, dividerOnLeft }) => {
        const image = await createImageBitmap(await (await fetch(source)).blob());
        const { width, height } = image;
        const context = new OffscreenCanvas(width, height).getContext("2d")!;
        context.drawImage(image, 0, 0);
        const centerX = Math.floor(width / 2);
        const centerY = Math.floor(height / 2);
        const points = [
          [dividerOnLeft ? 0 : width - 1, centerY],
          [dividerOnLeft ? 1 : 0, centerY],
          [dividerOnLeft ? width - 1 : width - 2, centerY],
          [centerX, 0],
          [centerX, height - 1],
        ];
        return points.map(([x, y]) => [...context.getImageData(x, y, 1, 1).data].slice(0, 3));
      }, { source: `data:image/png;base64,${screenshot.toString("base64")}`, dividerOnLeft });
      const focusColor = [0, 144, 241];
      expect(pixels, `Files divider and focus outline with primary sidebar on the ${primarySide}`)
        .toEqual([[240, 241, 242], focusColor, focusColor, focusColor, focusColor]);
    }
  } finally {
    await page.evaluate(async ({ workspace, sidebarLocation }) => {
      await (await import("/tests/workbench-preferences.fixture.ts")).setSidebarLocation(sidebarLocation);
      (await import("/tests/workbench-workspace.fixture.ts")).removeFileWorkspace(workspace);
    }, { workspace, sidebarLocation });
  }
});

for (const { key, action, inputLabel, item } of [
  { key: "Enter", action: "New File", inputLabel: "New file name", item: "created.txt" },
  { key: "Space", action: "New Folder", inputLabel: "New folder name", item: "created-directory" },
]) {
  test(`${key} runs the focused ${action} action in Explorer`, async ({ page }, testInfo) => {
    const root = testInfo.outputPath("explorer-project");
    await mkdir(root, { recursive: true });
    const tree = await mountExplorer(page, root);
    const rootRow = tree.getByRole("treeitem", { name: /^explorer-project\b/ });
    await expect(rootRow).toBeVisible();
    await tree.focus();
    await expect(tree).toHaveAttribute(
      "aria-activedescendant",
      (await rootRow.getAttribute("id"))!,
    );
    await page.keyboard.press("Enter");
    await expect(rootRow).toHaveAttribute("aria-selected", "true");

    await tree.press("Shift+F10");
    const menu = page.getByRole("menu", { name: "Actions for explorer-project", exact: true });
    await menu.getByRole("menuitem", { name: action, exact: true }).press(key);
    await expect(menu).toHaveCount(0);
    const input = tree.getByRole("textbox", { name: inputLabel, exact: true });
    await expect(input).toBeFocused();
    await input.fill(item);
    await input.press("Enter");

    await expect(tree.getByRole("treeitem", { name: item, exact: true })).toBeVisible();
    expect((await stat(join(root, item))).isDirectory()).toBe(key === "Space");
  });
}

test("Explorer toolbar creates items in the focused folder or file's parent", async ({
  page,
}, testInfo) => {
  const root = testInfo.outputPath("explorer-project");
  const docs = join(root, "docs");
  const src = join(root, "src");
  await Promise.all([mkdir(docs, { recursive: true }), mkdir(src, { recursive: true })]);
  await writeFile(join(src, "anchor.txt"), "Anchor");

  const tree = await mountExplorer(page, root);
  const toolbar = page.locator(".files-toolbar");
  await expect(toolbar.getByRole("button")).toHaveCount(4);
  const buttons = await toolbar.getByRole("button").all();
  expect(await Promise.all(buttons.map((button) => button.getAttribute("aria-label")))).toEqual([
    "New File",
    "New Folder",
    "Refresh Explorer",
    "Collapse Folders",
  ]);

  await tree.getByRole("treeitem", { name: "docs", exact: true }).click();
  await toolbar.getByRole("button", { name: "New File", exact: true }).click();
  const fileInput = tree.getByRole("textbox", { name: "New file name", exact: true });
  await fileInput.fill("readme.txt");
  await fileInput.press("Enter");
  await expect(tree.getByRole("treeitem", { name: "readme.txt", exact: true })).toBeVisible();
  expect((await stat(join(docs, "readme.txt"))).isFile()).toBe(true);

  const source = tree.getByRole("treeitem", { name: "src", exact: true });
  const anchor = tree.getByRole("treeitem", { name: "anchor.txt", exact: true });
  await source.click();
  await expect(anchor).toBeVisible();
  await source.dblclick();
  await expect(anchor).toHaveCount(0);
  await source.click();
  await anchor.click();
  await toolbar.getByRole("button", { name: "New Folder", exact: true }).click();
  const folderInput = tree.getByRole("textbox", { name: "New folder name", exact: true });
  await folderInput.fill("generated");
  await folderInput.press("Enter");
  await expect(tree.getByRole("treeitem", { name: "generated", exact: true })).toBeVisible();
  expect((await stat(join(src, "generated"))).isDirectory()).toBe(true);
});

test("Explorer toolbar keeps compact pane actions at desktop and narrow widths", async ({
  page,
}, testInfo) => {
  const root = testInfo.outputPath("compact-explorer");
  await mkdir(join(root, "nested"), { recursive: true });
  const tree = await mountExplorer(page, root);
  const toolbar = page.getByRole("toolbar", { name: "File actions", exact: true });
  const buttons = toolbar.getByRole("button");
  await expect(buttons).toHaveCount(4);

  for (const width of [900, 320]) {
    await page.setViewportSize({ width, height: 600 });
    await expect(page.locator(".files-toolbar")).toHaveCSS("height", "23px");
    await expect(toolbar).toHaveCSS("width", "92px");
    for (const button of await buttons.all()) {
      await expect(button).toHaveCSS("width", "20px");
      await expect(button).toHaveCSS("height", "20px");
      await expect(button.locator("span")).toHaveCSS("width", "16px");
      await expect(button.locator("span")).toHaveCSS("height", "16px");
      await expect(button).toBeInViewport({ ratio: 1 });
    }
    const boxes = await Promise.all((await buttons.all()).map((button) => button.boundingBox()));
    for (let index = 1; index < boxes.length; index++) {
      expect(boxes[index]!.x - boxes[index - 1]!.x).toBe(24);
      expect(boxes[index]!.y).toBe(boxes[0]!.y);
    }
  }

  const collapse = toolbar.getByRole("button", { name: "Collapse Folders", exact: true });
  await collapse.click();
  await expect(tree.getByRole("treeitem", { name: /^compact-explorer\b/ })).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  await expect(collapse).toBeDisabled();
  await expect(collapse).toHaveCSS("width", "20px");
});

async function mountExplorer(page: Page, root: string) {
  await page.goto("/tests/explorer-expanded-refresh.fixture.html");
  await page.evaluate(
    async (root) =>
      (await import("/tests/explorer-expanded-refresh.fixture.ts")).mountExplorer(root),
    root,
  );
  return page.getByRole("tree", { name: "Explorer", exact: true });
}
