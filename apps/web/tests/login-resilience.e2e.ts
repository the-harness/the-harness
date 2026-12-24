import { createServer } from "node:http";
import { readFileSync, mkdirSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { expect, test } from "@playwright/test";

let server: ReturnType<typeof createServer>;
let url: string;
test.beforeAll(async () => {
  const html = readFileSync(new URL("../../../packages/ui-auth/src/login.html", import.meta.url), "utf8")
    .replace("/* @harness/ui-auth/login.css */", readFileSync(new URL("../../../packages/ui-auth/src/login.css", import.meta.url), "utf8"));
  server = createServer((_request, response) => { response.setHeader("content-type", "text/html"); response.end(html); });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/?token=login-test`;
});
test.afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

for (const [saved, system, color] of [["dark", "light", "rgb(18, 19, 20)"], ["light", "dark", "rgb(255, 255, 255)"]] as const) {
  test(`standalone login respects saved ${saved} theme against ${system} OS`, async ({ browser }) => {
    const context = await browser.newContext({ colorScheme: system, viewport: { width: 1000, height: 700 } });
    await context.addInitScript((theme) => localStorage.setItem("harness:core:ui-workbench:theme", JSON.stringify({ theme })), saved);
    const page = await context.newPage();
    await page.goto(url);
    if (process.env.LOGIN_RESILIENCE_EVIDENCE) {
      mkdirSync(process.env.LOGIN_RESILIENCE_EVIDENCE, { recursive: true });
      await page.screenshot({ path: `${process.env.LOGIN_RESILIENCE_EVIDENCE}/theme-${saved}.png` });
    }
    await expect(page.getByRole("main")).toHaveCSS("background-color", color);
    await context.close();
  });
}

for (const [stored, system, color] of [
  [{ theme: "dark", kind: "light" }, "dark", "rgb(255, 255, 255)"],
  [{ theme: "light", kind: "dark" }, "light", "rgb(18, 19, 20)"],
] as const) {
  test(`standalone login respects persisted ${stored.kind} theme kind over ${stored.theme} preference`, async ({ browser }) => {
    const context = await browser.newContext({ colorScheme: system, viewport: { width: 1000, height: 700 } });
    await context.addInitScript((value) => localStorage.setItem("harness:core:ui-workbench:theme", JSON.stringify(value)), stored);
    const page = await context.newPage();
    await page.goto(url);
    await expect(page.getByRole("main")).toHaveCSS("background-color", color);
    await context.close();
  });
}

test("without JavaScript sign-in explains the requirement and never exposes a password in the URL", async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 1000, height: 700 } });
  const page = await context.newPage();
  await page.goto(url);
  if (process.env.LOGIN_RESILIENCE_EVIDENCE) {
    mkdirSync(process.env.LOGIN_RESILIENCE_EVIDENCE, { recursive: true });
    await page.screenshot({ path: `${process.env.LOGIN_RESILIENCE_EVIDENCE}/no-javascript.png` });
  }
  if (await page.getByRole("button", { name: "Sign in", exact: true }).isVisible()) {
    await page.getByLabel("Password", { exact: true }).fill("synthetic-password");
    const submitted = page.waitForRequest((request) => request.isNavigationRequest());
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    const request = await submitted;
    expect(request.url()).not.toContain("synthetic-password");
  }
  await expect(page.getByRole("alert")).toContainText("Enable JavaScript");
  await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeHidden();
  await expect(page.locator("form")).toHaveAttribute("method", "post");
  await context.close();
});
