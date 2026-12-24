import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, waitForWorkbench, type Page } from "./fixtures.ts";

async function createPersistedSession(page: Page, title: string) {
  const id = await page.evaluate(
    async (title) =>
      (await import("/tests/workbench-workspace.fixture.ts")).createPersistedSession({
        title,
        send: false,
      }),
    title,
  );
  await expect(page.locator(`[role="treeitem"][data-id="${id}"]`)).toContainText(title);
  await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible();
  return id;
}

test("returning to the primary chat tab from another tab focuses its composer without stealing tree focus", async ({
  page,
}, testInfo) => {
  const root = testInfo.outputPath("files");
  await mkdir(root, { recursive: true });
  await writeFile(join(root, "notes.txt"), "hello world\n");

  await page.goto("/");
  await waitForWorkbench(page);
  const tree = page.getByRole("tree", { name: "Sessions", exact: true });
  await expect(tree).toBeVisible({ timeout: 20_000 });

  const firstId = await createPersistedSession(page, "Primary focus return");
  const secondId = await createPersistedSession(page, "Secondary focus check");

  const firstRow = page.locator(`[role="treeitem"][data-id="${firstId}"]`);
  const secondRow = page.locator(`[role="treeitem"][data-id="${secondId}"]`);
  const primaryPanel = page.locator(".chat-panel:not([data-chat-tab-id])");
  const primaryComposer = primaryPanel.getByRole("textbox", { name: "Message Harness", exact: true });

  // Focus the Sessions tree while primary chat is already active: browsing must keep tree focus
  await tree.focus();
  await expect(tree).toBeFocused();
  await firstRow.click();
  await expect(primaryPanel.getByRole("heading", { name: "Primary focus return", exact: true })).toBeVisible();

  // Open a file tab in the same group so primary chat becomes inactive
  await page.evaluate(async (filePath) => {
    const { appScope } = await import("/tests/app-scope.ts");
    const { UiEditorService, openFileEditorTab } = await import("@harness/ui-editor");
    const { UiTabsService } = await import("@harness/ui-tabs");
    const { resolveAppOsPath } = await import("/tests/app-workspace.fixture.ts");
    const scope = appScope();
    const path = await resolveAppOsPath(filePath);
    await openFileEditorTab(scope.get(UiTabsService), scope.get(UiEditorService), {
      path,
      preview: false,
    });
  }, join(root, "notes.txt"));
  const fileTab = page.getByRole("tab", { name: "notes.txt", exact: true });
  await expect(fileTab).toHaveAttribute("aria-selected", "true");

  // 1. Clicking back to the primary chat tab focuses its composer
  const primaryTab = page.getByRole("tab", { name: "Primary focus return", exact: true });
  await primaryTab.click();
  await expect(primaryTab).toHaveAttribute("aria-selected", "true");
  await expect(primaryComposer).toBeFocused();
  await page.keyboard.type("Returned from file tab");
  await expect(primaryComposer).toHaveValue("Returned from file tab");

  // 2. Switching to the file tab and closing it refocuses the primary chat composer
  await fileTab.click();
  await expect(fileTab).toHaveAttribute("aria-selected", "true");
  await fileTab.getByRole("button", { name: /Close/i }).click();
  await expect(primaryTab).toHaveAttribute("aria-selected", "true");
  await expect(primaryComposer).toBeFocused();

  // 3. Opening a secondary chat tab then returning to the primary chat tab focuses its composer
  await secondRow.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Open in new tab", exact: true }).click();
  const secondaryTab = page.getByRole("tab", { name: "Secondary focus check", exact: true });
  await expect(secondaryTab).toHaveAttribute("aria-selected", "true");

  await primaryTab.click();
  await expect(primaryTab).toHaveAttribute("aria-selected", "true");
  await expect(primaryComposer).toBeFocused();
});

test("clicking primary tabs and empty areas across split groups focuses composer", async ({ page }) => {
  await page.goto("/");
  await waitForWorkbench(page);
  const tree = page.getByRole("tree", { name: "Sessions", exact: true });
  await expect(tree).toBeVisible({ timeout: 20_000 });

  const mainId = await createPersistedSession(page, "Split main focus");
  const sideId = await createPersistedSession(page, "Split side focus");
  const primaryPanel = page.locator(".chat-panel:not([data-chat-tab-id])");
  const primaryComposer = primaryPanel.getByRole("textbox", { name: "Message Harness", exact: true });

  await page.locator(`[role="treeitem"][data-id="${mainId}"]`).click();
  await expect(primaryPanel.getByRole("heading", { name: "Split main focus", exact: true })).toBeVisible();
  await page.evaluate(async (id) => {
    const { appScope } = await import("/tests/app-scope.ts");
    const { UiTabsService, PRIMARY_PANEL_ID } = await import("@harness/ui-tabs");
    const { UiSessionTitleService } = await import("@harness/session-title/ui");
    const { openChatTab } = await import("@harness/ui-chat-workbench");
    const tabs = appScope().get(UiTabsService);
    openChatTab(tabs, appScope().get(UiSessionTitleService), { id, title: "Split side focus", sidechat: true }, {
      split: { direction: "right", referenceGroupId: tabs.groupForPanel(PRIMARY_PANEL_ID) },
    });
  }, sideId);

  const sideComposer = page.locator(".chat-panel[data-chat-tab-id]").getByRole("textbox", { name: "Message Harness", exact: true });
  const primaryTab = page.getByRole("tab", { name: "Split main focus", exact: true });
  const sideTab = page.getByRole("tab", { name: "Split side focus", exact: true });

  await primaryTab.click();
  await expect(primaryComposer).toBeFocused();
  await sideTab.click();
  await expect(sideComposer).toBeFocused();

  await primaryPanel.getByRole("region", { name: "Messages", exact: true }).click();
  await expect(primaryComposer).toBeFocused();
  await tree.focus();
  await primaryPanel.locator(".chat-heading").click();
  await expect(primaryComposer).toBeFocused();
  await sideComposer.click();
  await primaryTab.click();
  await expect(primaryComposer).toBeFocused();

  // Real mouse drag verifies mousedown is not prevented (synthetic DragEvent would miss that).
  await page.evaluate(() => {
    let fired = false;
    document.addEventListener("dragstart", () => { fired = true; }, { capture: true, once: true });
    Reflect.set(window, "__dragStarted", () => fired);
  });
  const box = (await sideTab.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 40, box.y + box.height / 2 + 120, { steps: 4 });
  await page.mouse.up();
  expect(await page.evaluate(() => {
    const read = Reflect.get(window, "__dragStarted");
    return typeof read === "function" && read();
  })).toBe(true);
});
