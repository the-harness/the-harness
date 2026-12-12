import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test, type Page } from "./fixtures.ts";

const artifacts = "temp/artifacts/ux100";

async function completedSidechat(page: Page) {
  let responses = 0;
  const endpoint = createServer((_request, response) => {
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    response.end(`data: ${JSON.stringify({ choices: [{
      index: 0,
      delta: { content: ++responses === 1 ? "Main answer before side chat" : "Side answer to fill" },
      finish_reason: "stop",
    }] })}\n\ndata: [DONE]\n\n`);
  });
  await new Promise<void>((resolve) => endpoint.listen(0, "127.0.0.1", resolve));
  const { port } = endpoint.address() as AddressInfo;
  await page.goto("/");
  await page.getByRole("button", { name: "Open command palette", exact: true }).press("ControlOrMeta+n");
  const main = page.locator(".chat-panel:not([data-chat-tab-id])");
  const mainInput = main.getByRole("textbox", { name: "Message Harness", exact: true });
  await main.getByRole("button", { name: "Select agent preset", exact: true }).click();
  await page.getByRole("menuitemradio", { name: "Codex", exact: true }).click();
  const provider = await page.evaluate(
    async ({ url, name }) => (await import("/tests/sidechat.fixture.ts")).installProvider(url, name),
    { url: `http://127.0.0.1:${port}/v1`, name: "Side chat audit" },
  );
  await main.getByRole("button", { name: "Select model", exact: true }).click();
  await page.getByRole("treeitem", { name: "Side chat audit", exact: true }).click();
  await mainInput.fill("Hello");
  await mainInput.press("Enter");
  await expect(main.getByText("Main answer before side chat", { exact: true })).toBeVisible();
  await expect(mainInput).toBeEnabled();
  await mainInput.fill("/side");
  await expect(page.getByText("Start a side chat from this session", { exact: true })).toBeVisible();
  await mainInput.press("Enter");
  const side = page.locator(".chat-panel[data-chat-tab-id]");
  const sideInput = side.getByRole("textbox", { name: "Message Harness", exact: true });
  await sideInput.fill("Answer in side chat");
  await sideInput.press("Enter");
  await expect(side.getByText("Side answer to fill", { exact: true })).toBeVisible();
  await expect(side.getByRole("button", { name: "Fill into main chat", exact: true })).toBeVisible();
  return {
    main, mainInput, side, sideInput,
    async dispose() {
      endpoint.closeAllConnections();
      await new Promise<void>((resolve) => endpoint.close(() => resolve()));
      await page.evaluate(
        async (record) => (await import("/tests/sidechat.fixture.ts")).removeProvider(record), provider,
      );
    },
  };
}

test("filling a side answer focuses the main composer after the main toolbar was focused", async ({ page }) => {
  const chat = await completedSidechat(page);
  try {
    await chat.main.getByRole("button", { name: "Select model", exact: true }).focus();
    await chat.side.getByRole("button", { name: "Fill into main chat", exact: true }).click();
    await expect(chat.mainInput).toHaveValue("Side answer to fill");
    await page.screenshot({ path: `${artifacts}/fill-main-focus-${process.env.UX100_PHASE ?? "before"}.png` });
    await expect(chat.mainInput).toBeFocused();
  } finally {
    await chat.dispose();
  }
});

test("double clicking Fill appends a side answer only once", async ({ page }) => {
  const chat = await completedSidechat(page);
  try {
    await chat.side.getByRole("button", { name: "Fill into main chat", exact: true }).dblclick();
    await page.screenshot({ path: `${artifacts}/fill-doubleclick-${process.env.UX100_PHASE ?? "before"}.png` });
    await expect(chat.mainInput).toHaveValue("Side answer to fill");
    await expect(chat.mainInput).toBeFocused();
  } finally {
    await chat.dispose();
  }
});

test("side chat turn creation displays its pending state", async ({ page }) => {
  let waiting = false;
  let release: (() => void) | undefined;
  await page.routeWebSocket("**/api/transport/ws", (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((raw) => {
      const frame = JSON.parse(String(raw));
      if (waiting && frame.type === "request" && frame.route?.endsWith("rpc:sidechat.create")) {
        release = () => server.send(raw);
      } else {
        server.send(raw);
      }
    });
  });
  const chat = await completedSidechat(page);
  try {
    waiting = true;
    const create = chat.side.getByRole("button", { name: "Start Side Chat After This Turn", exact: true }).last();
    await create.click();
    await expect.poll(() => Boolean(release)).toBe(true);
    await page.screenshot({ path: `${artifacts}/sidechat-creating-${process.env.UX100_PHASE ?? "before"}.png` });
    await expect(chat.side.getByRole("button", { name: "Starting side chat…", exact: true })).toBeDisabled();
  } finally {
    release?.();
    await chat.dispose();
  }
});
