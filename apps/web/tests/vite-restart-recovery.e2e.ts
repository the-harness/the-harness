import { expect, test } from "@playwright/test";
import { createWebServer, type WebServer } from "../server.ts";

let web: WebServer;

test.beforeAll(async () => {
  process.env.HARNESS_DATA_DIR = ":memory:";
  process.env.HARNESS_MOCK_LLM = "1";
  process.env.HARNESS_TOKEN = "vite-restart-test-token";
  web = await createWebServer({ server: { host: "127.0.0.1", port: 0 } });
  await web.listen();
});

test.afterAll(async () => {
  await web?.close();
});

test("web workbench recovers cleanly across Vite server.restart()", async ({ page }) => {
  test.setTimeout(90_000);
  const pageErrors: string[] = [];
  page.on("pageerror", (err) => pageErrors.push(String(err)));

  const loginUrl = web.loginUrl.value!;
  await page.goto(loginUrl);
  await expect(page.locator("#app[data-v-app]")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("button", { name: "New conversation" }).first()).toBeVisible({
    timeout: 30_000,
  });

  // Trigger a restart and reload while it is in progress.
  const firstRestart = web.vite.restart();
  await page.reload();
  await firstRestart;

  await expect(page.locator("#app[data-v-app]")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("heading", { name: "Unable to load Harness" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "New conversation" }).first()).toBeVisible({
    timeout: 30_000,
  });

  // Trigger a second restart to verify the restart wrapper stays installed after Object.assign.
  await web.vite.restart();
  await page.reload();
  await expect(page.locator("#app[data-v-app]")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("heading", { name: "Unable to load Harness" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "New conversation" }).first()).toBeVisible({
    timeout: 30_000,
  });

  expect(pageErrors).toEqual([]);
});
