import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test, expect } from "@playwright/test";

let server: ReturnType<typeof createServer>;
let url: string;
let entryPath: string;
test.beforeAll(async () => {
  const html = readFileSync(process.env.HARNESS_STARTUP_HTML ?? new URL("../index.html", import.meta.url), "utf8");
  entryPath = html.match(/<script[^>]*type="module"[^>]*src="([^"]+)"/)![1]!;
  server = createServer((_request, response) => {
    response.setHeader("Content-Type", "text/html");
    response.end(html);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/?token=startup-test`;
});
test.afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

test("failed startup module shows a working reload action", async ({ page }) => {
  let attempts = 0;
  await page.route((url) => url.pathname === entryPath, (route) => { attempts++; return route.abort(); });
  await page.goto(url);
  await expect(page.getByRole("alert")).toContainText("Unable to load Harness");
  await page.getByRole("link", { name: "Reload Harness" }).click();
  await expect.poll(() => attempts).toBe(2);
  expect(page.url()).toContain("token=startup-test");
});
test("disabled JavaScript explains how to open Harness", async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  await page.goto(url);
  await expect(page.getByRole("heading", { name: "JavaScript is required" })).toBeVisible();
  await expect(page.getByRole("status")).toHaveCount(0);
  expect(await page.locator("#app").ariaSnapshot()).not.toContain("Loading Harness");
  await context.close();
});
test("slow startup announces loading to assistive technology", async ({ page }) => {
  await page.route((url) => url.pathname === entryPath, (route) => route.fulfill({ contentType: "text/javascript", body: "" }));
  await page.goto(url);
  await expect(page.getByRole("status")).toHaveText("Loading Harness…");
  expect(await page.locator("#app").ariaSnapshot()).toContain("Loading Harness");
});

test("slow startup has a visible loading message in a narrow window", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 560 });
  await page.emulateMedia({ colorScheme: "light" });
  await page.route((url) => url.pathname === entryPath, (route) => route.fulfill({ contentType: "text/javascript", body: "" }));
  await page.goto(url);
  await expect(page.locator(".harness-boot-shell")).toBeVisible();
  const directory = process.env.HARNESS_WELCOME_SCREENSHOTS;
  if (directory) {
    mkdirSync(directory, { recursive: true });
    await page.screenshot({ path: join(directory, "startup-feedback.png") });
  }
  const status = page.getByRole("status");
  await expect(status).toHaveText("Loading Harness…");
  await expect(status).toHaveCSS("clip-path", "none");
  await expect(status).toBeInViewport();
});

test("startup error page respects persisted theme kind over dark OS", async ({ browser }) => {
  const context = await browser.newContext({ colorScheme: "dark" });
  await context.addInitScript(() => {
    localStorage.setItem("harness:core:ui-workbench:theme", JSON.stringify({ theme: "dark", kind: "light" }));
  });
  const page = await context.newPage();
  await page.route((u) => u.pathname === entryPath, (route) => route.abort());
  await page.goto(url);
  await expect(page.getByRole("alert")).toContainText("Unable to load Harness");
  await expect(page.locator(".harness-boot-shell")).toHaveCSS("background-color", "rgb(255, 255, 255)");
  await expect(page.locator(".harness-boot-bar")).toHaveCSS("background-color", "rgb(250, 250, 253)");
  await context.close();
});

test("unpinned startup error page follows live OS color scheme changes", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await page.route((u) => u.pathname === entryPath, (route) => route.abort());
  await page.goto(url);
  await expect(page.getByRole("alert")).toContainText("Unable to load Harness");
  await expect(page.locator(".harness-boot-shell")).toHaveCSS("background-color", "rgb(18, 19, 20)");
  await page.emulateMedia({ colorScheme: "light" });
  await expect(page.locator(".harness-boot-shell")).toHaveCSS("background-color", "rgb(255, 255, 255)");
});

test("disabled JavaScript follows OS light color scheme", async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false, colorScheme: "light" });
  const page = await context.newPage();
  await page.goto(url);
  await expect(page.getByRole("heading", { name: "JavaScript is required" })).toBeVisible();
  await expect(page.locator(".harness-boot-shell")).toHaveCSS("background-color", "rgb(255, 255, 255)");
  await context.close();
});
