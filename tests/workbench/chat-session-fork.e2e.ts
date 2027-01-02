import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test } from "./fixtures.ts";

test("fork turn button and /fork create independent forked sessions in primary view", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Open command palette", exact: true }).press("ControlOrMeta+n");
  const main = page.locator(".chat-panel:not([data-chat-tab-id])");
  const composer = main.getByRole("textbox", { name: "Message Harness", exact: true });
  await expect(main.getByRole("heading", { name: "New conversation", exact: true })).toBeVisible();

  const endpoint = createServer((_request, response) => {
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    const choice = { index: 0, delta: { content: "First turn answer" }, finish_reason: "stop" };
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
    const modelPicker = main.getByRole("button", { name: "Select model", exact: true });
    await modelPicker.click();
    await page.getByRole("treeitem", { name: "Side chat fixture", exact: true }).click();
    await expect(modelPicker).toContainText("Side chat fixture");

    await composer.fill("First turn prompt");
    await composer.press("Enter");
    await expect(main.getByText("First turn answer", { exact: true })).toBeVisible();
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

  const tree = page.getByRole("tree", { name: "Sessions", exact: true });
  const sourceId = await tree.getByRole("treeitem", { selected: true }).getAttribute("data-id");
  expect(sourceId).toBeTruthy();

  const forkButton = main.getByRole("button", { name: "Fork Session After This Turn", exact: true });
  await expect(forkButton).toBeVisible();
  await forkButton.click();

  await expect.poll(async () => tree.getByRole("treeitem", { selected: true }).getAttribute("data-id")).not.toBe(sourceId);
  const forkedId = await tree.getByRole("treeitem", { selected: true }).getAttribute("data-id");
  expect(forkedId).toBeTruthy();
  const forkedRow = tree.locator(`[data-id="${forkedId}"]`);
  await expect(forkedRow.locator(".vc-tree-description")).toHaveText("Fork");
  await expect(forkedRow.locator(".vc-tree-label")).not.toContainText("(Fork)");

  const messages = main.getByRole("region", { name: "Messages" });
  await expect(messages.getByText("First turn prompt", { exact: true })).toBeVisible();
  await expect(messages.getByText("First turn answer", { exact: true })).toBeVisible();

  await composer.fill("/fork");
  await expect(page.getByText("Fork this conversation into a new session", { exact: true })).toBeVisible();
  await composer.press("Enter");

  await expect.poll(async () => tree.getByRole("treeitem", { selected: true }).getAttribute("data-id")).not.toBe(forkedId);
  const thirdId = await tree.getByRole("treeitem", { selected: true }).getAttribute("data-id");
  expect(thirdId).toBeTruthy();
  expect(thirdId).not.toBe(sourceId);
});
