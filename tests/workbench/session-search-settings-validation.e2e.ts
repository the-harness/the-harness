import { expect, test, waitForWorkbench, type Page } from "./fixtures.ts";

test.setTimeout(120_000);

async function capture(page: Page, name: string) {
  if (process.env.UX_SCREENSHOT_DIR) await page.screenshot({ path: `${process.env.UX_SCREENSHOT_DIR}/${name}.png` });
}

async function openIndexSettings(page: Page, fail = "") {
  const writes: unknown[] = [];
  let config = Object.fromEntries(["user", "assistant", "tool_call", "tool_result", "reasoning"].map((type) => [type, { enabled: true, maxChars: 20_000 }]));
  await page.routeWebSocket((url) => url.pathname === "/api/transport/ws", (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((raw) => {
      const frame = JSON.parse(raw.toString());
      const reply = (result: unknown) => socket.send(JSON.stringify({ type: "response", id: frame.id, ok: true, result: JSON.stringify(result) }));
      if (frame.type === "stream:open" && frame.route === "stream:state-sync:gateway.catalog") {
        socket.send(JSON.stringify({ type: "stream:data", id: frame.id, data: JSON.stringify({ type: "snapshot", snapshot: { value: { defaultHarnessId: "local", items: [{ harnessId: "local", name: "Local", kind: "test", status: "connected" }] } } }) }));
      } else if (frame.type === "request" && frame.route?.startsWith("rpc:session-search.")) {
        if (frame.route.endsWith(fail) && fail) {
          socket.send(JSON.stringify({ type: "response", id: frame.id, ok: false, error: "Index settings unavailable" }));
        } else if (frame.route.endsWith("getConfig")) reply(config);
        else if (frame.route.endsWith("updateConfig")) {
          const patch = JSON.parse(frame.body);
          writes.push(patch);
          config = Object.fromEntries(Object.entries(config).map(([key, value]) => [key, { ...value, ...patch[key] }]));
          reply(config);
        } else reply(undefined);
      } else {
        delete frame.harnessId;
        server.send(JSON.stringify(frame));
      }
    });
  });
  await page.goto("/");
  await waitForWorkbench(page);
  await page.keyboard.press("ControlOrMeta+,");
  const dialog = page.getByRole("dialog", { name: "Settings", exact: true });
  await dialog.getByRole("button", { name: "Conversation Search", exact: true }).click();
  return { dialog, writes };
}

test("conversation indexing rejects empty, fractional and out of range limits", async ({ page }) => {
  const { dialog, writes } = await openIndexSettings(page);
  const limit = dialog.getByRole("spinbutton").first();
  for (const value of ["", "123.5", "200001", "-1"]) {
    await limit.fill(value);
    await limit.press("Tab");
    await capture(page, "index-limit-validation");
    await expect(dialog.getByRole("alert")).toBeVisible();
    await expect(limit).toHaveValue("20000");
    expect(writes).toHaveLength(0);
  }
  await limit.fill("123");
  await limit.press("Tab");
  await expect.poll(() => writes).toEqual([{ user: { maxChars: 123 } }]);
  await expect(dialog.getByRole("alert")).toHaveCount(0);
});

test("conversation indexing limits identify their message layers", async ({ page }) => {
  const { dialog } = await openIndexSettings(page);
  await capture(page, "index-limit-labels");
  for (const label of ["User messages", "Assistant replies", "Tool calls", "Tool outputs", "Reasoning"]) {
    await expect(dialog.getByRole("spinbutton", { name: `${label} maximum indexed characters`, exact: true })).toBeVisible();
  }
});

test("conversation indexing reports load failures in Settings", async ({ page }) => {
  const { dialog } = await openIndexSettings(page, "getConfig");
  await capture(page, "index-load-error");
  await expect(dialog.getByRole("alert")).toContainText("Index settings unavailable");
});

for (const operation of ["updateConfig", "rebuildIndex"]) {
  test(`conversation indexing reports ${operation} failures and restores controls`, async ({ page }) => {
    const { dialog } = await openIndexSettings(page, operation);
    const limit = dialog.getByRole("spinbutton").first();
    await expect(limit).toHaveValue("20000");
    if (operation === "updateConfig") {
      await limit.fill("123");
      await limit.press("Tab");
    } else {
      await dialog.getByRole("button", { name: "Rebuild Search Index", exact: true }).click();
    }
    await expect(dialog.getByRole("alert")).toContainText("Index settings unavailable");
    await expect(limit).toHaveValue("20000");
    await expect(dialog.getByRole("button", { name: "Rebuild Search Index", exact: true })).toBeEnabled();
  });
}
