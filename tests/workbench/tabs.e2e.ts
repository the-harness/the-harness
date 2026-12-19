import { mockTerminalTransport } from "./terminal-transport.ts";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type Page } from "./fixtures.ts";

function getPrimaryTab(page: Page) {
  return page.getByRole("tab").filter({ has: page.locator('[data-primary-tab="true"]') });
}

async function openFileTab(page: Page, root: string, name: string, content = "file content") {
  await mkdir(root, { recursive: true });
  await writeFile(join(root, name), content);
  const workspace = await page.evaluate(
    async (folder) =>
      (await import("/tests/workbench-workspace.fixture.ts")).createFileWorkspace(folder),
    root,
  );
  await page
    .getByRole("tree", { name: "Explorer", exact: true })
    .getByRole("treeitem", { name, exact: true })
    .click();
  const tab = page.getByRole("tab", { name, exact: true });
  await expect(tab).toBeVisible();
  return {
    tab,
    cleanup: () =>
      page.evaluate(
        async (ws) =>
          (await import("/tests/workbench-workspace.fixture.ts")).removeFileWorkspace(ws),
        workspace,
      ),
  };
}

test("tab context actions target the clicked tab and support keyboard dismissal", async ({
  page,
}, testInfo) => {
  await page.goto("/");
  const primaryTab = getPrimaryTab(page);
  await expect(primaryTab).toBeVisible();
  const { tab: fileTab, cleanup } = await openFileTab(
    page,
    testInfo.outputPath("tab-context-ws"),
    "notes.txt",
  );
  try {
    await expect(fileTab).toHaveAttribute("aria-selected", "true");
    await fileTab.click({ button: "right" });
    const menu = page.getByRole("menu", { name: "Editor tab actions", exact: true });
    await menu.getByRole("menuitem", { name: "Close", exact: true }).click();
    await expect(fileTab).toHaveCount(0);
    await expect(primaryTab).toBeVisible();

    await primaryTab.press("Shift+F10");
    await expect(menu).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await expect(primaryTab).toBeFocused();

    const header = primaryTab.locator("xpath=ancestor::div[contains(@class, 'dv-tabs-and-actions-container')]");
    await header.click({ button: "right", position: { x: (await header.boundingBox())!.width - 4, y: 5 } });
    await expect(menu.getByRole("menuitem", { name: "Close", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(primaryTab).toBeFocused();
  } finally {
    await cleanup();
  }
});

test("a lower editor group paints the selected tab above the split divider", async ({
  page,
}, testInfo) => {
  await page.goto("/");
  const primaryTab = getPrimaryTab(page);
  await expect(primaryTab).toBeVisible();
  await page.evaluate(async () =>
    (await import("/tests/workbench-preferences.fixture.ts")).setTheme("dark"),
  );
  const { tab: fileTab, cleanup } = await openFileTab(
    page,
    testInfo.outputPath("lower-group-ws"),
    "split.txt",
  );
  try {
    await fileTab.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Move into New Group", exact: true }).press("ArrowRight");
    await page.getByRole("menuitem", { name: "Down", exact: true }).click();

    const pixelAt = async (x: number, y: number) => {
      const screenshot = await page.screenshot({ clip: { x, y, width: 1, height: 1 }, scale: "css" });
      return page.evaluate(async (source) => {
        const image = await createImageBitmap(await (await fetch(source)).blob());
        const context = new OffscreenCanvas(1, 1).getContext("2d")!;
        context.drawImage(image, 0, 0);
        return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3);
      }, `data:image/png;base64,${screenshot.toString("base64")}`);
    };

    await fileTab.click();
    await page.mouse.move(5, 5);
    const bounds = (await fileTab.boundingBox())!;
    expect(bounds.y).toBeGreaterThan((await primaryTab.boundingBox())!.y);
    expect(bounds.height).toBe(35);
    const x = Math.ceil(bounds.x) + 10;
    const y = Math.ceil(bounds.y);
    const divider = await pixelAt(Math.ceil(bounds.x + bounds.width) + 10, y);
    const focused = await pixelAt(x, y);
    expect(divider).toEqual([68, 68, 68]);
    expect(focused).toEqual([57, 148, 188]);
    expect(await pixelAt(x, y + bounds.height - 1)).toEqual([18, 19, 20]);

    await primaryTab.click();
    await page.mouse.move(5, 5);
    await expect(fileTab).toHaveAttribute("aria-selected", "true");
    const unfocused = await pixelAt(x, y);
    expect(unfocused).not.toEqual(focused);
    expect(unfocused).not.toEqual(divider);
  } finally {
    await cleanup();
  }
});

test("tabs show icons and close controls before hovering, including inactive tabs", async ({
  page,
}, testInfo) => {
  const root = testInfo.outputPath("tabs-workspace");
  await mkdir(root, { recursive: true });
  await writeFile(join(root, "package.json"), '{"name":"tabs-fixture"}');
  await writeFile(join(root, "readme.md"), "# Tabs Fixture\n");
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Files", exact: true })).toBeVisible();
  const workspace = await page.evaluate(
    async (root) =>
      (await import("/tests/workbench-workspace.fixture.ts")).createFileWorkspace(root),
    root,
  );
  const explorer = page.getByRole("tree", { name: "Explorer", exact: true });
  await explorer.getByRole("treeitem", { name: "package.json", exact: true }).click();
  await explorer.getByRole("treeitem", { name: "readme.md", exact: true }).click();
  await page.mouse.move(5, 5);

  const primaryTab = getPrimaryTab(page);
  const primaryIcon = primaryTab.locator(".workbench-tab-icon");
  await expect(primaryIcon).toBeVisible();
  await expect(primaryTab.getByRole("button")).toHaveCount(0);

  for (const title of ["package.json", "readme.md"]) {
    const tab = page.getByRole("tab", { name: title, exact: true });
    const icon = tab.locator(".workbench-tab-icon");
    const close = tab.getByRole("button", { name: `Close ${title}`, exact: true });
    await expect(icon).toBeVisible();
    await expect
      .poll(() => icon.evaluate((element) => getComputedStyle(element).maskImage))
      .not.toBe("none");
    await expect(close).toBeVisible();
    await expect(close).toHaveCSS("opacity", "1");
  }

  await page.getByRole("button", { name: "Close package.json", exact: true }).click();
  await expect(page.getByRole("tab", { name: "package.json", exact: true })).toHaveCount(0);
  await expect(page.getByRole("tab", { name: "readme.md", exact: true })).toHaveAttribute(
    "aria-selected",
    "true",
  );

  await page.getByRole("button", { name: "Close readme.md", exact: true }).click();
  await expect(page.getByRole("tab", { name: "readme.md", exact: true })).toHaveCount(0);
  await explorer.getByRole("treeitem", { name: "readme.md", exact: true }).click();
  await expect(
    page.getByRole("tab", { name: "readme.md", exact: true }).locator(".workbench-tab-icon"),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Close readme.md", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Close Files", exact: true })).toHaveCount(0);

  await page.getByRole("tab", { name: "readme.md", exact: true }).click({ button: "middle" });
  await expect(page.getByRole("tab", { name: "readme.md", exact: true })).toHaveCount(0);
  await page.evaluate(
    async (workspace) =>
      (await import("/tests/workbench-workspace.fixture.ts")).removeFileWorkspace(workspace),
    workspace,
  );
});

test("command palette highlights query matches, renders keybinding badges, and executes commands", async ({
  page,
}) => {
  const shell = {
    id: "tabs-shell",
    title: "Tabs shell",
    cwd: "/workspace",
    pid: 1,
    cols: 80,
    rows: 24,
    exited: false,
    exitCode: null,
  };
  await mockTerminalTransport(page, { list: () => [shell] });
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Open command palette" })).toBeVisible();
  await page.keyboard.press("F1");
  const input = page.getByRole("combobox", { name: "Search commands", exact: true });
  await expect(input).toBeVisible();
  await expect(input).toBeFocused();

  await input.fill(">Terminal");
  const option = page.getByRole("option", { name: /Layout: Toggle Terminal/ });
  await expect(option).toBeVisible();
  await expect(option.locator(".highlight")).toHaveText("Terminal");
  await expect(option.locator(".command-key").first()).toBeVisible();

  await input.press("Enter");
  await expect(input).toHaveCount(0);
  const terminal = page.getByRole("heading", { name: "Terminal", exact: true });
  await expect(terminal).toBeVisible();
  const bottom = page.getByRole("button", { name: "Toggle bottom panel" });
  await expect(bottom).toHaveAttribute("aria-pressed", "true");
  await bottom.click();
  await expect(page.locator('[data-workbench-part="below"]')).toHaveJSProperty("inert", true);
  await expect(page.locator('[data-workbench-part="below"]')).not.toBeInViewport();

  await page.keyboard.press("F1");
  await input.fill(">New conversation");
  await input.press("Enter");
  await expect(page.getByRole("textbox", { name: "Message Harness" })).toBeVisible();
  await expect(page.getByRole("tab", { name: "New conversation", exact: true })).toBeVisible();
});

test("dragging a single tab in a group onto its own group edge does not split or show drop overlay", async ({
  page,
}, testInfo) => {
  await page.goto("/");
  await expect(getPrimaryTab(page)).toBeVisible();
  const { tab: fileTab, cleanup } = await openFileTab(
    page,
    testInfo.outputPath("drag-self-ws"),
    "drag.txt",
  );
  try {
    await fileTab.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Move into New Group", exact: true }).press("ArrowRight");
    await page.getByRole("menuitem", { name: "Right", exact: true }).click();

    const groups = page.locator(".dv-groupview");
    const initialGroupCount = await groups.count();
    const fileGroup = fileTab.locator("xpath=ancestor::div[contains(@class, 'dv-groupview')]");
    const groupBox = await fileGroup.boundingBox();
    if (!groupBox) throw new Error("Missing bounding box");

    const target = fileGroup.locator(".dv-content-container");
    const targetBox = await target.boundingBox();
    if (!targetBox) throw new Error("Missing content container bounding box");

    await page.evaluate(() => {
      (window as unknown as { __dropzoneSeen: boolean }).__dropzoneSeen = false;
      const observer = new MutationObserver(() => {
        if (document.querySelector(".dv-drop-target-dropzone")) {
          (window as unknown as { __dropzoneSeen: boolean }).__dropzoneSeen = true;
        }
      });
      observer.observe(document.body, { childList: true, subtree: true });
    });

    await fileTab.dragTo(target, {
      targetPosition: { x: targetBox.width / 2, y: targetBox.height - 12 },
    });

    const dropzoneSeen = await page.evaluate(
      () => (window as unknown as { __dropzoneSeen: boolean }).__dropzoneSeen,
    );
    expect(dropzoneSeen).toBe(false);

    await expect(groups).toHaveCount(initialGroupCount);
  } finally {
    await cleanup();
  }
});

test("closing the last secondary editor tab keeps the primary tab centered and keeps auxiliary sidebar on the outer side", async ({
  page,
}, testInfo) => {
  await page.goto("/");
  const primaryTab = getPrimaryTab(page);
  const filesButton = page.getByRole("button", { name: "Files", exact: true });
  const conversations = page.getByRole("region", { name: "Conversations", exact: true });
  await expect(primaryTab).toBeVisible();
  await expect(filesButton).toBeVisible();
  await expect(conversations).toBeVisible();

  const { tab: fileTab, cleanup } = await openFileTab(
    page,
    testInfo.outputPath("close-last-ws"),
    "close.txt",
  );
  try {
    await page.getByRole("button", { name: "Close close.txt", exact: true }).click();
    await expect(fileTab).toHaveCount(0);
    await expect(primaryTab).toBeVisible();

    const conversationsBox = (await conversations.boundingBox())!;
    const primaryBox = (await primaryTab.boundingBox())!;
    const filesBox = (await filesButton.boundingBox())!;
    expect(conversationsBox.x).toBeLessThan(primaryBox.x);
    expect(primaryBox.x).toBeLessThan(filesBox.x);
  } finally {
    await cleanup();
  }
});
