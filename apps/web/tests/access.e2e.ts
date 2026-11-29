import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test, expect } from "@playwright/test";

test("waits for login before initializing the workbench transport", async ({ context, page }) => {
  await context.clearCookies();
  const connections: string[] = [];
  page.on("websocket", (socket) => {
    if (socket.url().includes("/api/transport/ws")) connections.push(socket.url());
  });
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Harness Login" })).toBeVisible();
  expect(connections).toEqual([]);
  await page.getByPlaceholder("Password").fill(process.env.HARNESS_PASSWORD || "workbench-test-password");
  const connected = page.waitForEvent("websocket", {
    predicate: (socket) => socket.url().includes("/api/transport/ws"),
  });
  await page.getByRole("button", { name: "Sign in" }).click();
  await connected;
  await expect(page.getByRole("heading", { name: "Harness Login" })).toHaveCount(0);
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
