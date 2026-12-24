import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test, type Locator, type Page } from "./fixtures.ts";

// Side chats fork persisted conversations, so the new conversation sends a message first.
async function startConversation(page: Page) {
  await expect(page.getByRole("tree", { name: "Conversations", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Open command palette", exact: true }).press("ControlOrMeta+n");
  const main = page.locator(".chat-panel:not([data-chat-tab-id])");
  const composer = main.getByRole("textbox", { name: "Message Harness", exact: true });
  await expect(main.getByRole("heading", { name: "New conversation", exact: true })).toBeVisible();
  await composer.fill("Hello");
  await composer.press("Enter");
  await expect(main.getByText("Processed:")).toBeVisible();
  await main.getByRole("button", { name: "Stop response", exact: true }).click();
  await expect(composer).toBeEnabled();
}

async function activeSidechatRow(page: Page) {
  const panel = page.locator(".dv-active-group .chat-panel[data-chat-tab-id]");
  const tabId = await panel.getAttribute("data-chat-tab-id");
  const sessionId = await page.evaluate(async (tabId) =>
    (await import("/tests/sidechat.fixture.ts")).sessionForTab(tabId), tabId!);
  return page.getByRole("tree", { name: "Conversations", exact: true }).locator(`[data-id="${sessionId}"]`);
}

test("creating a side chat keeps the source selected until the source is deleted", async ({ page }) => {
  await page.goto("/");
  await startConversation(page);
  const tree = page.getByRole("tree", { name: "Conversations", exact: true });
  const sourceId = await tree.getByRole("treeitem", { selected: true }).getAttribute("data-id");
  const source = tree.locator(`[data-id="${sourceId}"]`);
  await expect(source).toHaveAttribute("aria-selected", "true");

  const statusStreams: string[] = [];
  page.on("websocket", (socket) => {
    if (new URL(socket.url()).pathname !== "/api/transport/ws") return;
    socket.on("framesent", ({ payload }) => {
      const frame = JSON.parse(String(payload));
      if (frame.type === "stream:open" && frame.route === "stream:state-sync:chatControl.active") {
        statusStreams.push(frame.scope.at(-1) ?? "");
      }
    });
  });
  await page.reload();
  const main = page.locator(".chat-panel:not([data-chat-tab-id])");
  const composer = main.getByRole("textbox", { name: "Message Harness", exact: true });
  await composer.fill("/side");
  await expect(page.getByText("Start a side chat from this session", { exact: true })).toBeVisible();
  await composer.press("Enter");
  const sideTab = page.getByRole("tab", { name: "Side chat", exact: true });
  await expect(sideTab).toBeVisible();
  const side = await activeSidechatRow(page);
  await expect(side).toHaveAccessibleName(/^Side chat,/);
  await expect(side).toBeVisible();
  const sideId = await side.getAttribute("data-id");
  await expect.poll(() => statusStreams).toContain(sideId!);
  expect(statusStreams).not.toContain("");
  await expect(source).toHaveAttribute("aria-selected", "true");

  // Deleting a conversation also deletes its side chats.
  const dialogs: string[] = [];
  page.on("dialog", (dialog) => {
    dialogs.push(dialog.message());
    void dialog.accept();
  });
  await source.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Delete conversation…", exact: true }).click();
  await expect(source).toHaveCount(0);
  await expect(side).toHaveCount(0);
  await expect(sideTab).toHaveCount(0);
  expect(dialogs).toHaveLength(1);
});

test("the focused conversation row keeps the Side chat description when it has no inline actions", async ({ page }) => {
  await page.goto("/");
  await startConversation(page);
  const composer = page.getByRole("textbox", { name: "Message Harness", exact: true });
  await composer.fill("/side");
  await expect(page.getByText("Start a side chat from this session", { exact: true })).toBeVisible();
  await composer.press("Enter");

  const tree = page.getByRole("tree", { name: "Conversations", exact: true });
  const row = await activeSidechatRow(page);
  await row.click();
  await page.mouse.move(1, 1);
  await tree.focus();
  await expect(tree).toBeFocused();
  await expect(row).toHaveClass(/\bfocused\b/);
  await expect(row.locator(".actions")).toBeHidden();
  const description = row.locator(".vc-tree-description");
  await expect(description).toHaveText("Side chat");
  await expect(description).toBeVisible();
});

test("opening multiple side chats shares one split and keeps Conversations visible", async ({ page }) => {
  await page.setViewportSize({ width: 1050, height: 900 });
  await page.goto("/");
  await startConversation(page);

  const composer = page.locator(".chat-panel:not([data-chat-tab-id])")
    .getByRole("textbox", { name: "Message Harness", exact: true });
  const sidebar = page.getByRole("region", { name: "Conversations", exact: true });
  const sideTabs = page.getByRole("tab", { name: "Side chat", exact: true });
  const sideComposer = page.locator(".dv-active-group .chat-panel[data-chat-tab-id]")
    .getByRole("textbox", { name: "Message Harness", exact: true });

  for (const count of [1, 2]) {
    await composer.fill("/side");
    await expect(page.getByText("Start a side chat from this session", { exact: true })).toBeVisible();
    await composer.press("Enter");
    await expect(sideTabs).toHaveCount(count);
    await expect(sideComposer).toBeFocused();
    await expect(sidebar).not.toHaveAttribute("inert", "");
    await expect(sidebar).toBeInViewport();
  }

  await expect(page.locator(".dv-groupview").filter({ has: sideTabs })).toHaveCount(1);
});

test("new side chat splits choose their direction once based on the available space", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await startConversation(page);

  const main = page.locator(".chat-panel:not([data-chat-tab-id])")
    .getByRole("textbox", { name: "Message Harness", exact: true });
  const sidebar = page.getByRole("region", { name: "Conversations", exact: true });
  const sideRows: Locator[] = [];
  const mainTab = page.getByRole("tab", { name: "Hello", exact: true });
  const sideTabs = page.getByRole("tab", { name: "Side chat", exact: true });
  const activeSidechat = page.locator(".dv-active-group .chat-panel[data-chat-tab-id]");
  const sideComposer = activeSidechat.getByRole("textbox", { name: "Message Harness", exact: true });
  const splitDirection = async () => {
    const mainBounds = await mainTab.boundingBox();
    const sideBounds = await sideTabs.first().boundingBox();
    if (!mainBounds || !sideBounds) return undefined;
    return sideBounds.y > mainBounds.y ? "down" : sideBounds.x > mainBounds.x ? "right" : undefined;
  };

  for (const count of [1, 2]) {
    await main.fill("/side");
    await expect(page.getByText("Start a side chat from this session", { exact: true })).toBeVisible();
    await main.press("Enter");
    await expect(sideTabs).toHaveCount(count);
    sideRows.push(await activeSidechatRow(page));
  }
  await expect.poll(splitDirection).toBe("right");
  for (const remaining of [1, 0]) {
    await sideTabs.last().getByRole("button", { name: "Close Side chat", exact: true }).click();
    await expect(sideTabs).toHaveCount(remaining);
  }

  await page.setViewportSize({ width: 960, height: 900 });
  await expect(sidebar).not.toHaveAttribute("inert", "");
  await expect(sidebar).toBeInViewport();
  await sideRows[0]!.click();
  await expect(sideComposer).toBeFocused();
  await expect(sidebar).not.toHaveAttribute("inert", "");
  await expect(sidebar).toBeInViewport();
  await expect(main).toBeVisible();
  await expect.poll(splitDirection).toBe("down");
  const firstTabId = await activeSidechat.getAttribute("data-chat-tab-id");

  await sideRows[1]!.click();
  await expect(sideComposer).toBeFocused();
  await expect(activeSidechat).not.toHaveAttribute("data-chat-tab-id", firstTabId!);
  await expect(sidebar).not.toHaveAttribute("inert", "");
  await expect(sidebar).toBeInViewport();
  await expect(sideTabs).toHaveCount(2);
  await expect.poll(splitDirection).toBe("down");

  await sideComposer.fill("Keep this draft");
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(main).toBeVisible();
  await expect(sidebar).not.toHaveAttribute("inert", "");
  await expect(sidebar).toBeInViewport();
  await expect.poll(splitDirection).toBe("down");
  await expect(sideComposer).toBeFocused();
  await expect(sideComposer).toHaveValue("Keep this draft");

  for (const remaining of [1, 0]) {
    await sideTabs.last().getByRole("button", { name: "Close Side chat", exact: true }).click();
    await expect(sideTabs).toHaveCount(remaining);
  }
  await sideRows[0]!.click();
  await expect.poll(splitDirection).toBe("right");

  await page.setViewportSize({ width: 692, height: 900 });
  await expect(sidebar).toHaveAttribute("inert", "");
  await expect(sidebar).not.toBeInViewport();
  await expect.poll(splitDirection).toBe("right");
});

test("starting a side chat from a side chat turn forks the side chat", async ({ page }) => {
  await page.goto("/");
  await startConversation(page);

  const mainComposer = page.locator(".chat-panel:not([data-chat-tab-id])")
    .getByRole("textbox", { name: "Message Harness", exact: true });
  await mainComposer.fill("/side");
  await expect(page.getByText("Start a side chat from this session", { exact: true })).toBeVisible();
  await mainComposer.press("Enter");

  const sideTabs = page.getByRole("tab", { name: "Side chat", exact: true });
  await expect(sideTabs).toHaveCount(1);

  const activeSidechat = page.locator(".dv-active-group .chat-panel[data-chat-tab-id]");
  const sideComposer = activeSidechat.getByRole("textbox", { name: "Message Harness", exact: true });
  // The default browser-test model waits for abort. The fork needs a completed assistant turn.
  const endpoint = createServer((_request, response) => {
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    const choice = { index: 0, delta: { content: "Completed side answer" }, finish_reason: "stop" };
    response.end(`data: ${JSON.stringify({ choices: [choice] })}\n\ndata: [DONE]\n\n`);
  });
  await new Promise<void>((resolve) => endpoint.listen(0, "127.0.0.1", resolve));
  const { port } = endpoint.address() as AddressInfo;
  let provider: { id: string; revision: string } | undefined;
  try {
    provider = await page.evaluate(
      async (url) => (await import("/tests/sidechat.fixture.ts")).installProvider(url),
      `http://127.0.0.1:${port}/v1`,
    );
    const modelPicker = activeSidechat.getByRole("button", { name: "Select model", exact: true });
    await modelPicker.click();
    await page.getByRole("treeitem", { name: "Side chat fixture", exact: true }).click();
    await expect(modelPicker).toContainText("Side chat fixture");
    await sideComposer.fill("Follow up in side chat");
    await sideComposer.press("Enter");
    await expect(activeSidechat.getByText("Completed side answer", { exact: true })).toBeVisible();
    await expect(activeSidechat.getByRole("button", { name: "Stop response", exact: true })).toHaveCount(0);
    await expect(activeSidechat.getByRole("button", { name: "Start Side Chat After This Turn" })).toBeVisible();
  } finally {
    endpoint.closeAllConnections();
    await new Promise<void>((resolve) => endpoint.close(() => resolve()));
    if (provider) {
      await page.evaluate(
        async (record) => (await import("/tests/sidechat.fixture.ts")).removeProvider(record),
        provider,
      );
    }
  }

  const firstTabId = await activeSidechat.getAttribute("data-chat-tab-id");
  const firstSessionId = await page.evaluate(async (tabId) =>
    (await import("/tests/sidechat.fixture.ts")).sessionForTab(tabId), firstTabId!);
  await activeSidechat.getByRole("button", { name: "Start Side Chat After This Turn", exact: true }).last().click();

  await expect(page.locator(".dv-active-group").getByRole("tab")).toHaveCount(2);
  await expect(activeSidechat).not.toHaveAttribute("data-chat-tab-id", firstTabId!);
  const messages = activeSidechat.getByRole("region", { name: "Messages" });
  await expect(messages.getByText("Follow up in side chat", { exact: true })).toBeVisible();

  await expect(activeSidechat.getByRole("button", { name: "Fill into parent side chat", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Close Follow up in side chat", exact: true }).click();
  await activeSidechat.getByRole("button", { name: "Fill into parent side chat", exact: true }).click();
  await expect(page.locator(".dv-active-group").getByRole("tab")).toHaveCount(2);
  await expect.poll(async () => page.evaluate(async (tabId) =>
    (await import("/tests/sidechat.fixture.ts")).sessionForTab(tabId),
  (await activeSidechat.getAttribute("data-chat-tab-id"))!)).toBe(firstSessionId);
  await expect(sideComposer).toHaveValue("Completed side answer");
  await activeSidechat.getByRole("button", { name: "Fill into main chat", exact: true }).click();
  await expect(mainComposer).toHaveValue("Completed side answer");
  await expect(mainComposer).toBeFocused();
});


test("failed side chat creation keeps the slash command available for retry", async ({ page }) => {
  let failNext = true;
  await page.routeWebSocket("**/api/transport/ws", (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((message) => {
      const frame = JSON.parse(String(message));
      if (failNext && frame.type === "request" && frame.route === "rpc:sidechat.create") {
        failNext = false;
        socket.send(JSON.stringify({ type: "response", id: frame.id, ok: false, error: "Side chat temporarily unavailable" }));
      } else server.send(message);
    });
    server.onMessage((message) => socket.send(message));
  });
  await page.goto("/");
  await startConversation(page);
  const composer = page.getByRole("textbox", { name: "Message Harness", exact: true });
  await composer.fill("/side");
  await composer.press("Enter");
  await expect(page.getByText("Side chat temporarily unavailable", { exact: true })).toBeVisible();
  await expect(composer).toHaveValue("/side");
  await composer.press("Enter");
  await expect(page.getByRole("tab", { name: "Side chat", exact: true })).toBeVisible();
});

test("invalid side chat arguments remain editable", async ({ page }) => {
  await page.goto("/");
  await startConversation(page);
  const composer = page.getByRole("textbox", { name: "Message Harness", exact: true });
  await composer.fill("/side explain this");
  await composer.press("Enter");
  await expect(page.getByText("Use /side without arguments.", { exact: true })).toBeVisible();
  await expect(composer).toHaveValue("/side explain this");
  await expect(page.getByRole("tab", { name: "Side chat", exact: true })).toHaveCount(0);
});

test("a delayed side chat does not open over a different conversation", async ({ page }) => {
  let release: (() => void) | undefined;
  await page.routeWebSocket("**/api/transport/ws", (socket) => {
    const server = socket.connectToServer();
    const creates = new Set<string>();
    socket.onMessage((message) => {
      const frame = JSON.parse(String(message));
      if (frame.type === "request" && frame.route === "rpc:sidechat.create") creates.add(frame.id);
      server.send(message);
    });
    server.onMessage((message) => {
      const frame = JSON.parse(String(message));
      if (frame.type === "response" && creates.delete(frame.id)) release = () => socket.send(message);
      else socket.send(message);
    });
  });
  await page.goto("/");
  await startConversation(page);
  const composer = page.getByRole("textbox", { name: "Message Harness", exact: true });
  await composer.fill("/side");
  await composer.press("Enter");
  await expect.poll(() => !!release).toBe(true);
  await page.getByRole("button", { name: "Open command palette", exact: true }).press("ControlOrMeta+n");
  await expect(page.getByRole("heading", { name: "New conversation", exact: true })).toBeVisible();
  release!();
  await expect(page.getByRole("tab", { name: "Side chat", exact: true })).toHaveCount(0);
  await expect(composer).toBeFocused();
});
