import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test, expect, waitForWorkbench } from "../../../tests/workbench/fixtures.ts";

test("waits for login before initializing the workbench transport", async ({ context, page }) => {
  await context.clearCookies();
  const connections: string[] = [];
  const modules: string[] = [];
  page.on("request", (request) => {
    if (/\/(?:@vite|@id|@fs|src)\//.test(new URL(request.url()).pathname)) modules.push(request.url());
  });
  page.on("websocket", (socket) => {
    connections.push(socket.url());
  });
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Sign in to Harness" })).toBeVisible();
  expect(connections).toEqual([]);
  expect(modules).toEqual([]);
  await page.getByLabel("Password", { exact: true }).fill("incorrect-password");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("alert")).toHaveText("Invalid password");
  expect(connections).toEqual([]);
  expect(modules).toEqual([]);
  await page.getByLabel("Password", { exact: true }).fill(process.env.HARNESS_PASSWORD || "workbench-test-password");
  const connected = page.waitForEvent("websocket", {
    predicate: (socket) => socket.url().includes("/api/transport/ws"),
  });
  const hmr = page.waitForEvent("websocket", {
    predicate: (socket) => socket.url().includes("/__hmr"),
  });
  await page.getByRole("button", { name: "Sign in" }).click();
  await Promise.all([connected, hmr]);
  await expect(page.getByRole("heading", { name: "Sign in to Harness" })).toHaveCount(0);
});

test("does not initialize the workbench when the authentication status request fails", async ({ page }) => {
  const connections: string[] = [];
  page.on("websocket", (socket) => {
    if (socket.url().includes("/api/transport/ws")) connections.push(socket.url());
  });
  await page.route("**/api/auth/status", (route) => route.fulfill({ status: 503, body: "unavailable" }));
  await page.goto("/");
  await expect(page.getByText("Unable to check authentication. Please sign in.")).toBeVisible();
  expect(connections).toEqual([]);
});

test("rejects a same-host foreign-origin page borrowing the browser session for WebSocket access", async ({ page, baseURL }) => {
  const hostile = createServer((_request, response) => {
    response.setHeader("content-type", "text/html");
    response.end("<!doctype html><title>Foreign origin</title>");
  });
  await new Promise<void>((resolve) => hostile.listen(0, "127.0.0.1", resolve));
  try {
    await page.goto(`http://127.0.0.1:${(hostile.address() as AddressInfo).port}`);
    const moduleUrl = `${baseURL}/src/main.ts`;
    const scriptResponse = page.waitForResponse((response) => response.url() === moduleUrl);
    await page.evaluate((url) => {
      const script = document.createElement("script");
      script.src = url;
      document.body.append(script);
    }, moduleUrl);
    expect((await scriptResponse).status()).toBe(403);
    const result = await page.evaluate((url) => new Promise<string>((resolve) => {
      const socket = new WebSocket(url);
      socket.onopen = () => { socket.close(); resolve("accepted"); };
      socket.onerror = () => resolve("rejected");
    }), `${baseURL!.replace("http:", "ws:")}/api/transport/ws`);
    expect(result).toBe("rejected");
  } finally {
    await new Promise<void>((resolve) => hostile.close(() => resolve()));
  }
});


test("initializes the local Harness runtime after login", async ({ page }) => {
  await page.goto("/");
  const result = await page.evaluate(() => new Promise<{ connectFrame: unknown; identityFrame: { ok: boolean; result?: string }; harnessId: string }>((resolve, reject) => {
    const socket = new WebSocket(`${location.origin.replace("http:", "ws:")}/api/transport/ws`);
    let requestedHarnessId: string | undefined;
    let connectFrame: unknown;
    socket.onopen = () => socket.send(JSON.stringify({ type: "hello", id: "startup" }));
    socket.onmessage = ({ data }) => {
      const frame = JSON.parse(String(data));
      if (frame.type === "ready") {
        socket.send(JSON.stringify({
          type: "stream:open",
          id: "catalog",
          scope: [],
          route: "stream:state-sync:gateway.catalog",
        }));
      }
      if (frame.type === "stream:data" && frame.id === "catalog" && !requestedHarnessId) {
        const payload = JSON.parse(String(frame.data));
        const harnessId = payload?.snapshot?.value?.defaultHarnessId;
        if (typeof harnessId === "string" && harnessId.length > 0) {
          requestedHarnessId = harnessId;
          socket.send(JSON.stringify({ type: "stream:close", id: "catalog" }));
          socket.send(JSON.stringify({
            type: "request",
            id: "connect",
            route: "rpc:gateway.connectHarness",
            body: JSON.stringify({ harnessId }),
          }));
        }
      }
      if (frame.type === "response" && frame.id === "connect") {
        connectFrame = frame;
        socket.send(JSON.stringify({
          type: "request",
          id: "identity",
          harnessId: requestedHarnessId,
          route: "rpc:harnessIdentity.get",
        }));
      }
      if (frame.type === "response" && frame.id === "identity") {
        socket.close();
        resolve({ connectFrame, identityFrame: frame, harnessId: requestedHarnessId ?? "" });
      }
    };
    socket.onerror = () => reject(new Error("Harness transport connection failed"));
  }));
  expect(result.harnessId).toMatch(/^h_/);
  expect(result.connectFrame).toMatchObject({ ok: true });
  expect(result.identityFrame).toMatchObject({ ok: true });
  expect(JSON.parse(result.identityFrame.result ?? "{}")).toEqual({ harnessId: result.harnessId });
});

test("starts the first response in a fresh conversation", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Open command palette", exact: true }).press("ControlOrMeta+n");
  const composer = page.getByRole("textbox", { name: "Message Harness", exact: true });
  await composer.fill("Hello");
  await composer.press("Enter");
  await expect(page.getByText("Processed:", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Stop response", exact: true }).click();
  await expect(composer).toBeEnabled();
});

test("keeps persisted history while starting a resumed conversation", async ({ page }) => {
  const endpoint = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => { body += chunk; });
    request.on("end", () => {
      const resumed = body.includes("Second request");
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      const choice = {
        index: 0,
        delta: { content: resumed ? "Second response streaming" : "Completed response" },
        finish_reason: resumed ? null : "stop",
      };
      response.write(`data: ${JSON.stringify({ choices: [choice] })}\n\n`);
      if (!resumed) response.end("data: [DONE]\n\n");
    });
  });
  await new Promise<void>((resolve) => endpoint.listen(0, "127.0.0.1", resolve));
  try {
    await page.goto("/");
    await waitForWorkbench(page);
    const url = `http://127.0.0.1:${(endpoint.address() as AddressInfo).port}/v1`;
    await page.evaluate(async (url) =>
      (await import("/tests/sidechat.fixture.ts")).installProvider(url), url);
    await page.getByRole("button", { name: "Open command palette", exact: true }).press("ControlOrMeta+n");
    const composer = page.getByRole("textbox", { name: "Message Harness", exact: true });
    const messages = page.getByRole("region", { name: "Messages", exact: true });
    await page.getByRole("button", { name: "Select model", exact: true }).click();
    await page.getByRole("treeitem", { name: "Side chat fixture", exact: true }).click();
    await composer.fill("First persisted request");
    await composer.press("Enter");
    await expect(messages.getByText("Completed response", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Stop response", exact: true })).toHaveCount(0);
    await page.reload();
    await expect(messages.getByText("First persisted request", { exact: true })).toBeVisible();
    await composer.fill("Second request");
    await composer.press("Enter");
    await expect(messages.getByText("Second response streaming", { exact: true })).toBeVisible();
    await expect(messages.getByText("First persisted request", { exact: true })).toBeVisible();
    await expect(messages.getByText("Completed response", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Stop response", exact: true }).click();
    await expect(composer).toBeEnabled();
  } finally {
    endpoint.closeAllConnections();
    await new Promise<void>((resolve) => endpoint.close(() => resolve()));
  }
});
