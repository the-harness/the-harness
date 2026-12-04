import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test, expect } from "../../../tests/workbench/fixtures.ts";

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
