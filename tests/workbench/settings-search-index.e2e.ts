import { expect, test } from "./fixtures.ts";

test("finds conversation indexing preferences through Settings search", async ({ page }) => {
  await page.routeWebSocket((url) => url.pathname === "/api/transport/ws", (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((raw) => {
      const frame = JSON.parse(raw.toString());
      if (frame.type === "stream:open" && frame.path === "/stream/state-sync:gateway.catalog") {
        const data = JSON.stringify({ type: "snapshot", snapshot: { value: {
          defaultHarnessId: "local",
          items: [{ harnessId: "local", name: "Local", kind: "test", status: "connected" }],
        } } });
        socket.send(JSON.stringify({ type: "stream:data", id: frame.id, data }));
      } else if (frame.type === "request" && frame.path === "/rpc/session-search.getConfig") {
        const result = Object.fromEntries(
          ["user", "assistant", "tool_call", "tool_result", "reasoning"].map((type) => [
            type, { enabled: true, maxChars: 20_000 },
          ]),
        );
        socket.send(JSON.stringify({ type: "response", id: frame.id, ok: true, result: JSON.stringify(result) }));
      } else {
        delete frame.harnessId;
        server.send(JSON.stringify(frame));
      }
    });
  });
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Manage", exact: true })).toBeVisible();
  await page.keyboard.press("ControlOrMeta+,");
  const search = page.getByRole("searchbox", { name: "Search settings", exact: true });
  await expect(page.getByRole("switch", { name: "Enable Reasoning indexing", exact: true })).toBeVisible();
  await search.fill("reasoning");
  await expect(page.getByRole("button", { name: "Conversation Search (1)", exact: true })).toBeVisible();
  await expect(page.getByRole("switch", { name: "Enable Reasoning indexing", exact: true })).toBeVisible();
  await search.fill("Max chars");
  await expect(page.getByRole("button", { name: "Conversation Search (1)", exact: true })).toBeVisible();
  await expect(page.getByRole("switch", { name: "Enable User messages indexing", exact: true })).toBeVisible();
});

test("keeps Settings open when Escape is used by an input method", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Manage", exact: true })).toBeVisible();
  await page.keyboard.press("ControlOrMeta+,");
  const dialog = page.getByRole("dialog", { name: "Settings", exact: true });
  const search = dialog.getByRole("searchbox", { name: "Search settings", exact: true });
  await search.fill("work");
  for (const composition of [{ isComposing: true }, { keyCode: 229 }]) {
    await search.evaluate((input, composition) => {
      input.dispatchEvent(new KeyboardEvent("keydown", {
        key: "Escape", bubbles: true, cancelable: true, ...composition,
      }));
    }, composition);
    await expect(dialog).toBeVisible();
    await expect(search).toBeFocused();
    await expect(search).toHaveValue("work");
  }
  await search.press("Escape");
  await expect(dialog).toHaveCount(0);
});
