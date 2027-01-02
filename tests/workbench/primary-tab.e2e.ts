import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { openWithEmptySessionCatalog } from "../helpers/empty-session-catalog.ts";
import { expect, test, waitForWorkbench, type Page } from "./fixtures.ts";

async function openWelcome(page: Page) {
  await page.evaluate(async () =>
    (await import("/tests/workbench-workspace.fixture.ts")).openWelcome());
}

async function sendAndSettle(page: Page, scope: ReturnType<Page["locator"]>, message: string) {
  if (!providers.has(page)) await installProvider(page);
  const composer = scope.getByRole("textbox", { name: "Message Harness", exact: true });
  const picker = scope.getByRole("button", { name: "Select model", exact: true });
  if (!(await picker.textContent())?.includes("Side chat fixture")) {
    await picker.click();
    await page.getByRole("treeitem", { name: "Side chat fixture", exact: true }).click();
  }
  await composer.fill(message);
  await composer.press("Enter");
  await expect(scope.getByText("Completed primary answer", { exact: true }).last()).toBeVisible();
  await expect(scope.getByRole("button", { name: "Stop response", exact: true })).toHaveCount(0);
  await expect(composer).toBeEnabled();
}

async function openSidechatFromMain(page: Page) {
  const main = page.locator(".chat-panel:not([data-chat-tab-id])");
  const composer = main.getByRole("textbox", { name: "Message Harness", exact: true });
  await composer.fill("/side");
  const sideOption = page.getByRole("option", { name: /^\/side\b/ });
  await expect(sideOption).toBeVisible();
  await composer.press("Enter");
}

type ModelFixture = { endpoint: ReturnType<typeof createServer>; provider?: { id: string; revision: string } };
const providers = new Map<Page, ModelFixture>();

async function installProvider(page: Page) {
  const endpoint = createServer((_request, response) => {
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    const choice = { index: 0, delta: { content: "Completed primary answer" }, finish_reason: "stop" };
    response.end(`data: ${JSON.stringify({ choices: [choice] })}\n\ndata: [DONE]\n\n`);
  });
  await new Promise<void>((resolve) => endpoint.listen(0, "127.0.0.1", resolve));
  providers.set(page, { endpoint });
  const { port } = endpoint.address() as AddressInfo;
  const provider = await page.evaluate(async (url) =>
    (await import("/tests/sidechat.fixture.ts")).installProvider(url), `http://127.0.0.1:${port}/v1`);
  providers.set(page, { endpoint, provider });
}

test.afterEach(async ({ page }) => {
  const record = providers.get(page);
  if (!record) return;
  try {
    if (record.provider) {
      await page.evaluate(
        async (provider) => (await import("/tests/sidechat.fixture.ts")).removeProvider(provider),
        record.provider,
      );
    }
  } finally {
    record.endpoint.closeAllConnections();
    await new Promise<void>((resolve) => record.endpoint.close(() => resolve()));
    providers.delete(page);
  }
});

test("primary tab starts on Welcome, has no close control, and cannot be closed or moved", async ({
  page,
}, testInfo) => {
  const root = testInfo.outputPath("primary-welcome-ws");
  await mkdir(root, { recursive: true });
  await writeFile(join(root, "notes.txt"), "hello");
  await openWithEmptySessionCatalog(page);
  await waitForWorkbench(page);
  const welcomeTab = page.getByRole("tab", { name: "Welcome", exact: true });
  await expect(welcomeTab).toBeVisible();
  await expect(welcomeTab.getByRole("button")).toHaveCount(0);

  await expect(welcomeTab).toHaveAttribute("draggable", "false");

  await welcomeTab.click({ button: "middle" });
  await expect(welcomeTab).toBeVisible();

  const created = await page.evaluate(
    async (folder) =>
      (await import("/tests/workbench-workspace.fixture.ts")).createFileWorkspace(folder),
    root,
  );
  try {
    await page
      .getByRole("tree", { name: "Explorer", exact: true })
      .getByRole("treeitem", { name: "notes.txt", exact: true })
      .click();
    const fileTab = page.getByRole("tab", { name: "notes.txt", exact: true });
    await expect(fileTab).toBeVisible();

    const tabTitles = page.locator(".dv-tabs-container [role='tab']");
    await expect(tabTitles).toHaveCount(2);
    const primaryTab = tabTitles.first();
    expect((await primaryTab.boundingBox())!.x).toBeLessThan((await fileTab.boundingBox())!.x);

    await primaryTab.click({ button: "right" });
    const menu = page.getByRole("menu", { name: "Editor tab actions", exact: true });
    await expect(menu.getByRole("menuitem", { name: "Close", exact: true })).toBeDisabled();
    await expect(menu.getByRole("menuitem", { name: "Close to the Left", exact: true })).toBeDisabled();
    await expect(menu.getByRole("menuitem", { name: "Move into New Group", exact: true })).toHaveCount(0);
    await expect(menu.getByRole("menuitem", { name: "Close Others", exact: true })).toBeEnabled();
    await menu.getByRole("menuitem", { name: "Close Others", exact: true }).click();
    await expect(fileTab).toHaveCount(0);
    await expect(primaryTab).toBeVisible();

    await page
      .getByRole("tree", { name: "Explorer", exact: true })
      .getByRole("treeitem", { name: "notes.txt", exact: true })
      .click();
    await expect(fileTab).toBeVisible();
    await fileTab.click({ button: "right" });
    await menu.getByRole("menuitem", { name: "Move into New Group", exact: true }).press("ArrowRight");
    await expect(page.getByRole("menuitem", { name: "Left", exact: true })).toBeDisabled();
    await expect(page.getByRole("menuitem", { name: "Right", exact: true })).toBeEnabled();
    await page.keyboard.press("Escape");
  } finally {
    await page.evaluate(
      async (ws) =>
        (await import("/tests/workbench-workspace.fixture.ts")).removeFileWorkspace(ws),
      created,
    );
  }
});

test("primary tab switches across Workspace, Session, and Welcome with focus & fallback", async ({
  page,
}, testInfo) => {
  const root = testInfo.outputPath("primary-ws");
  await mkdir(root, { recursive: true });
  await writeFile(join(root, "readme.txt"), "hello");

  await page.goto("/");
  await waitForWorkbench(page);
  await openWelcome(page);
  await expect(page.getByRole("tab", { name: "Welcome", exact: true })).toBeVisible();

  const created = await page.evaluate(
    async (folder) =>
      (await import("/tests/workbench-workspace.fixture.ts")).createFileWorkspace(folder),
    root,
  );

  const tree = page.getByRole("tree", { name: "Conversations", exact: true });
  const workspaceItem = tree.locator(`[data-id="workspace:${created.workspaceId}"]`);
  await expect(workspaceItem).toBeVisible();

  await workspaceItem.click();
  const workspaceTab = page.getByRole("tab", { name: "New workspace", exact: true });
  await expect(workspaceTab).toBeVisible();
  await expect(workspaceTab.getByRole("button")).toHaveCount(0);

  await workspaceItem.getByRole("button", { name: "New conversation here", exact: true }).click();
  const mainChat = page.locator(".chat-panel:not([data-chat-tab-id])");
  await expect(mainChat).toBeVisible();
  await sendAndSettle(page, mainChat, "Root Alpha");

  const alphaTab = page.getByRole("tab", { name: "Root Alpha", exact: true });
  await expect(alphaTab).toBeVisible();

  await page
    .getByRole("tree", { name: "Explorer", exact: true })
    .getByRole("treeitem", { name: "readme.txt", exact: true })
    .click();
  const fileTab = page.getByRole("tab", { name: "readme.txt", exact: true });
  await expect(fileTab).toHaveAttribute("aria-selected", "true");

  const alphaRow = tree.getByRole("treeitem", { name: /^Root Alpha,/ });
  await alphaRow.click();
  await expect(alphaTab).toHaveAttribute("aria-selected", "true");
  await expect(mainChat).toBeVisible();

  page.on("dialog", (dialog) => void dialog.accept());
  await alphaRow.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Delete conversation…", exact: true }).click();
  await expect(alphaRow).toHaveCount(0);
  await expect(workspaceTab).toBeVisible();

  await workspaceItem.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Delete workspace…", exact: true }).click();
  await expect(workspaceItem).toHaveCount(0);
  await expect(page.getByRole("tab", { name: "Welcome", exact: true })).toBeVisible();
});

test("the primary chat keeps its draft during a background launch and switches on a focused launch", async ({ page }) => {
  await page.goto("/");
  await waitForWorkbench(page);
  await page.getByRole("button", { name: "Open command palette", exact: true }).press("ControlOrMeta+n");
  const composer = page.locator(".chat-panel:not([data-chat-tab-id])")
    .getByRole("textbox", { name: "Message Harness", exact: true });
  await composer.fill("Original draft");
  const tree = page.getByRole("tree", { name: "Conversations", exact: true });
  const source = tree.getByRole("treeitem", { selected: true });
  await sendAndSettle(page, page.locator(".chat-panel:not([data-chat-tab-id])"), "Source conversation");
  const sourceId = await source.getAttribute("data-id");
  await composer.fill("Original draft");
  const backgroundId = await page.evaluate(async () =>
    (await import("/tests/workbench-workspace.fixture.ts")).launchSession({
      prompt: "Background draft", title: "Background launch", focus: false,
    }),
  );
  await expect(tree.locator(`[data-id="${backgroundId}"]`)).toHaveCount(0);
  await expect(source).toHaveAttribute("data-id", sourceId!);
  await expect(composer).toHaveValue("Original draft");

  const focusedId = await page.evaluate(async () =>
    (await import("/tests/workbench-workspace.fixture.ts")).launchSession({
      prompt: "Focused draft", title: "Focused launch",
    }),
  );
  await expect(tree.locator(`[data-id="${focusedId}"]`)).toHaveCount(0);
  await expect(page.getByRole("tab", { name: "Focused launch", exact: true })).toBeVisible();
  await expect(composer).toHaveValue("Focused draft");
  await expect(composer).toBeFocused();
  await tree.locator(`[data-id="${sourceId}"]`).click();
  await expect(composer).toHaveValue("Original draft");
  await page.evaluate(async (ids) =>
    (await import("/tests/workbench-workspace.fixture.ts")).removeSessions(ids),
    [sourceId!, backgroundId, focusedId],
  );
});

test("sidechat can act as root, demotes when ancestor opens, and closes when leaving root", async ({
  page,
}, testInfo) => {
  const root = testInfo.outputPath("sidechat-ws");
  await mkdir(root, { recursive: true });

  await page.goto("/");
  await waitForWorkbench(page);
  await openWelcome(page);
  await expect(page.getByRole("tab", { name: "Welcome", exact: true })).toBeVisible();
  const created = await page.evaluate(
    async (folder) =>
      (await import("/tests/workbench-workspace.fixture.ts")).createFileWorkspace(folder),
    root,
  );

  const tree = page.getByRole("tree", { name: "Conversations", exact: true });
  const workspaceItem = tree.locator(`[data-id="workspace:${created.workspaceId}"]`);
  await expect(workspaceItem).toBeVisible();

  await workspaceItem.getByRole("button", { name: "New conversation here", exact: true }).click();
  const mainChat = page.locator(".chat-panel:not([data-chat-tab-id])");
  await sendAndSettle(page, mainChat, "Session A");

  await openSidechatFromMain(page);
  const sideTabs = page.getByRole("tab", { name: "Side chat", exact: true });
  await expect(sideTabs).toHaveCount(1);
  const sideChat = page.locator(".chat-panel[data-chat-tab-id]");
  await sendAndSettle(page, sideChat, "Side B");
  const sessionARow = tree.getByRole("treeitem", { name: /^Session A,/ });
  const sideBRow = tree.getByRole("treeitem", { name: /^Side B,/ });
  await expect(sideBRow).toBeVisible();

  const sideComposer = sideChat.getByRole("textbox", { name: "Message Harness", exact: true });
  await sideComposer.fill("/side");
  await expect(page.getByRole("option", { name: /^\/side\b/ })).toBeVisible();
  await sideComposer.press("Enter");
  await expect(page.getByRole("tab", { name: "Side chat", exact: true })).toHaveCount(1);
  await expect(page.getByRole("tab", { name: "Side B", exact: true })).toHaveCount(1);
  await expect(page.getByRole("tab", { name: "Session A", exact: true })).toBeVisible();

  await workspaceItem.click();
  await expect(page.getByRole("tab", { name: "New workspace", exact: true })).toBeVisible();
  await expect(page.getByRole("tab", { name: "Side B", exact: true })).toHaveCount(0);
  await expect(page.getByRole("tab", { name: "Side chat", exact: true })).toHaveCount(0);

  await sideBRow.click();
  await expect(page.getByRole("tab", { name: "Side B", exact: true })).toBeVisible();
  await expect(page.locator(".chat-panel:not([data-chat-tab-id])")).toBeVisible();
  await expect(page.locator(".chat-panel[data-chat-tab-id]")).toHaveCount(0);

  await sessionARow.click();
  await expect(page.getByRole("tab", { name: "Session A", exact: true })).toBeVisible();
  await expect(page.getByRole("tab", { name: "Side B", exact: true })).toBeVisible();
  await expect(page.locator(".chat-panel[data-chat-tab-id]")).toHaveCount(1);

  await workspaceItem.getByRole("button", { name: "New conversation here", exact: true }).click();
  await expect(page.getByRole("tab", { name: "Side B", exact: true })).toHaveCount(0);

  await sessionARow.click();
  await sideBRow.click();
  await expect(page.getByRole("tab", { name: "Side B", exact: true })).toBeVisible();

  page.on("dialog", (dialog) => void dialog.accept());
  await sessionARow.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Delete conversation…", exact: true }).click();
  await expect(sessionARow).toHaveCount(0);
  await expect(sideBRow).toHaveCount(0);
  await expect(page.getByRole("tab", { name: "Side B", exact: true })).toHaveCount(0);
  await expect(page.getByRole("tab", { name: "New workspace", exact: true })).toBeVisible();
});

test("closing a sidechat split tab prevents auto-reopening when returning to its ancestor", async ({
  page,
}, testInfo) => {
  const root = testInfo.outputPath("sidechat-closed-ws");
  await mkdir(root, { recursive: true });

  await page.goto("/");
  await waitForWorkbench(page);
  await openWelcome(page);
  const created = await page.evaluate(
    async (folder) =>
      (await import("/tests/workbench-workspace.fixture.ts")).createFileWorkspace(folder),
    root,
  );

  const tree = page.getByRole("tree", { name: "Sessions", exact: true });
  const workspaceItem = tree.locator(`[data-id="workspace:${created.workspaceId}"]`);
  await expect(workspaceItem).toBeVisible();

  await tree.locator(`[data-id="new-session:${created.workspaceId}"]`).click();
  const mainChat = page.locator(".chat-panel:not([data-chat-tab-id])");
  await sendAndSettle(page, mainChat, "Session A");

  await openSidechatFromMain(page);
  const sideChat = page.locator(".chat-panel[data-chat-tab-id]");
  await sendAndSettle(page, sideChat, "Side B");
  const sessionARow = tree.getByRole("treeitem", { name: /^Session A,/ });
  const sideBRow = tree.getByRole("treeitem", { name: /^Side B,/ });
  await expect(sideBRow).toBeVisible();

  await page.getByRole("button", { name: "Close Side B", exact: true }).click();
  await expect(page.locator(".chat-panel[data-chat-tab-id]")).toHaveCount(0);

  await workspaceItem.click();
  await expect(page.getByRole("tab", { name: "New workspace", exact: true })).toBeVisible();

  await sideBRow.click();
  await expect(page.getByRole("tab", { name: "Side B", exact: true })).toBeVisible();
  await expect(page.locator(".chat-panel:not([data-chat-tab-id])")).toBeVisible();
  await expect(page.locator(".chat-panel[data-chat-tab-id]")).toHaveCount(0);

  await sessionARow.click();
  await expect(page.getByRole("tab", { name: "Session A", exact: true })).toBeVisible();
  await expect(page.getByRole("tab", { name: "Side B", exact: true })).toHaveCount(0);
  await expect(page.locator(".chat-panel[data-chat-tab-id]")).toHaveCount(0);

  await sideBRow.click();
  await expect(page.getByRole("tab", { name: "Side B", exact: true })).toBeVisible();
  await expect(page.locator(".chat-panel[data-chat-tab-id]")).toHaveCount(1);
});

test("primary tab stays locked at index 0 even when dragging tabs", async ({ page }, testInfo) => {
  const root = testInfo.outputPath("primary-drag-ws");
  await mkdir(root, { recursive: true });
  await writeFile(join(root, "drag.txt"), "hello");
  await page.goto("/");
  await waitForWorkbench(page);
  const allTabs = page.locator(".dv-tabs-container [role='tab']");
  const primaryTab = allTabs.first();
  await expect(primaryTab).toBeVisible();
  await expect(primaryTab).toHaveAttribute("data-tab-panel-id", "primary");

  const created = await page.evaluate(
    async (folder) =>
      (await import("/tests/workbench-workspace.fixture.ts")).createFileWorkspace(folder),
    root,
  );
  try {
    await page
      .getByRole("tree", { name: "Explorer", exact: true })
      .getByRole("treeitem", { name: "drag.txt", exact: true })
      .click();
    const fileTab = page.getByRole("tab", { name: "drag.txt", exact: true });
    await expect(fileTab).toBeVisible();

    const primaryBox = (await primaryTab.boundingBox())!;
    const fileBox = (await fileTab.boundingBox())!;
    expect(primaryBox.x).toBeLessThan(fileBox.x);

    await page.mouse.move(fileBox.x + fileBox.width / 2, fileBox.y + fileBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(primaryBox.x + 2, primaryBox.y + primaryBox.height / 2, { steps: 10 });
    await page.mouse.up();

    await expect(allTabs).toHaveCount(2);
    await expect(allTabs.first()).toHaveAttribute("data-tab-panel-id", "primary");
    await expect(allTabs.nth(1)).toHaveAccessibleName("drag.txt");
  } finally {
    await page.evaluate(
      async (ws) =>
        (await import("/tests/workbench-workspace.fixture.ts")).removeFileWorkspace(ws),
      created,
    );
  }
});
