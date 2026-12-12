import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createServer as createViteServer } from "vite-plus";
import { expect, test as base, type Page } from "@playwright/test";

const fixture = "/tests/auth-connection-audit.fixture.ts";
const stage = process.env.AUTH_AUDIT_STAGE ?? "after";
const evidenceDirectory = process.env.AUTH_AUDIT_EVIDENCE;

export const test = base.extend<{}, { preview: string }>({
  preview: [async ({}, use) => {
    const root = fileURLToPath(new URL("..", import.meta.url));
    const vite = await createViteServer({ root, configFile: `${root}/vite.config.ts`, cacheDir: `${root}/../../temp/artifacts/auth-connection/vite-cache`, server: { middlewareMode: true, hmr: false, warmup: { clientFiles: [] } } });
    const server = createServer(vite.middlewares);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      await use(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    } finally {
      await vite.close();
      if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }, { scope: "worker" }],
});
export { expect, readFileSync };
export async function evidence(page: Page, name: string) {
  if (!evidenceDirectory) return;
  mkdirSync(evidenceDirectory, { recursive: true });
  await page.screenshot({ path: `${evidenceDirectory}/${name}-${stage}.png`, animations: "disabled" });
  writeFileSync(`${evidenceDirectory}/${name}-${stage}.aria.txt`, await page.locator("body").ariaSnapshot());
}
export async function mount(page: Page, url: string, mode: "auth" | "connection") {
  await page.route("**/auth-audit?*", (route) => route.fulfill({ contentType: "text/html", body: '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="app"></div>' }));
  await page.goto(`${url}/auth-audit?token=auth-audit-preview`);
  await page.evaluate(async ({ fixture, mode }) => (await import(fixture)).mount(mode), { fixture, mode });
}
export async function invoke(page: Page, method: string) { await page.evaluate(async ({ fixture, method }) => (await import(fixture))[method](), { fixture, method }); }
export async function standalone(page: Page, url: string) {
  const html = readFileSync(new URL("../../../packages/ui-auth/src/login.html", import.meta.url), "utf8").replace("/* @harness/ui-auth/login.css */", readFileSync(new URL("../../../packages/ui-auth/src/login.css", import.meta.url), "utf8"));
  await page.route("**/standalone-audit?*", (route) => route.fulfill({ contentType: "text/html", body: html }));
  await page.goto(`${url}/standalone-audit?token=auth-audit-preview`);
}
