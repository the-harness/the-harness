import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { createWebServer, type WebServer } from "../server.ts";
import { createServerModuleLoader } from "../server-modules.ts";

let web: WebServer;
let dataDir: string;

test.beforeAll(async () => {
  const artifacts = resolve("temp/artifacts");
  await mkdir(artifacts, { recursive: true });
  dataDir = await mkdtemp(resolve(artifacts, "web-restart-"));
  process.env.HARNESS_DATA_DIR = dataDir;
  process.env.HARNESS_MOCK_LLM = "1";
  process.env.HARNESS_TOKEN = "vite-restart-test-token";
  web = await createWebServer({ server: { host: "127.0.0.1", port: 0 } });
  await web.listen();
});

test.afterAll(async () => {
  await web?.close();
  if (dataDir) await rm(dataDir, { recursive: true, force: true });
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

test("workbench frame policy follows the in-app proxy after server scope replacement", async ({
  request,
}) => {
  const policy = async () => {
    const url = new URL(web.loginUrl.value!);
    let csp: string | undefined;
    await expect
      .poll(
        async () => {
          const response = await request.get(url.href, { headers: { Origin: url.origin } });
          csp = response.headers()["content-security-policy"];
          return csp;
        },
        { timeout: 30_000 },
      )
      .toMatch(/frame-src 'self' http:\/\/\*\.s-[\da-f]+\.proxy\.localhost:\d+/);
    return csp;
  };
  const initial = await policy();
  const load = createServerModuleLoader(web.vite);
  const runtime = await load<typeof import("../src/server/dev.ts")>("/src/server/dev.ts");
  runtime.disposeServerScope();
  expect(await policy()).not.toBe(initial);
});

test("dev server initializes browser proxy frame-ancestors for its bound port", async ({
  request,
}) => {
  const bound = web.httpServer.address();
  if (!bound || typeof bound === "string") throw new Error("Missing web server address");
  const load = createServerModuleLoader(web.vite);
  const runtime = await load<typeof import("../src/server/dev.ts")>("/src/server/dev.ts");
  const { BrowserProxyService } =
    await load<typeof import("@harness/browser-proxy")>("@harness/browser-proxy");
  const url = new URL(web.loginUrl.value!);
  await expect
    .poll(
      async () => {
        const res = await request.get(url.href, { headers: { Origin: url.origin } });
        return res.headers()["content-security-policy"];
      },
      { timeout: 30_000 },
    )
    .toMatch(/frame-src 'self' http:\/\/\*\.s-[\da-f]+\.proxy\.localhost:\d+/);

  const scope = runtime.getServerScope();
  await scope.ready();
  const proxy = scope.get(BrowserProxyService);
  const upstream = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/html", "x-frame-options": "SAMEORIGIN" });
    res.end("ok");
  });
  const previous = process.env.ALLOW_LOCAL_HOSTS;
  process.env.ALLOW_LOCAL_HOSTS = "1";
  try {
    await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
    const uBound = upstream.address();
    if (!uBound || typeof uBound === "string") throw new Error("Missing upstream address");
    const res = await fetch(proxy.toProxyUrl(`http://127.0.0.1:${uBound.port}/`), {
      headers: { "sec-fetch-dest": "iframe" },
    });
    const csp = res.headers.get("content-security-policy") ?? "";
    expect(csp).toContain(
      `frame-ancestors http://localhost:${bound.port} http://127.0.0.1:${bound.port}`,
    );
  } finally {
    if (previous === undefined) delete process.env.ALLOW_LOCAL_HOSTS;
    else process.env.ALLOW_LOCAL_HOSTS = previous;
    upstream.close();
  }
});

test("the workbench restores a saved conversation and its images after a server restart", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await page.goto(web.loginUrl.value!);
  await page.getByRole("button", { name: "New conversation", exact: true }).click();
  const input = page.getByRole("textbox", { name: "Message Harness" });
  await input.fill("Restore this attachment");
  await page.locator('.composer input[type="file"]').setInputFiles({
    name: "first.png",
    mimeType: "image/png",
    buffer: await page.screenshot({ clip: { x: 0, y: 0, width: 48, height: 48 } }),
  });
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await expect(page.getByText("Processed: Restore this attachment")).toBeVisible();
  const stop = page.getByRole("button", { name: "Stop response", exact: true });
  await stop.click();
  await expect(stop).toBeHidden();
  const thumbnail = page.getByRole("button", { name: "Preview first.png" }).locator("img");
  await expect(thumbnail).toHaveJSProperty("naturalWidth", 48);

  await web.vite.restart();
  await page.reload();
  await expect(thumbnail).toHaveJSProperty("naturalWidth", 48, { timeout: 30_000 });
  await expect(input).toBeEditable();
});

test("a restored in-app page stays under user control until explicitly released", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const upstream = createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "text/html" });
    if (req.url === "/appendix") {
      res.end("<title>Appendix</title><p>Manual tab</p>");
      return;
    }
    const content = req.url === "/article?page=2" ? "Second page" : "Start";
    res.end(
      `<title>Reading notes</title><p>${content}</p><a href="/appendix" target="_blank">Open appendix</a>`,
    );
  });
  const previous = process.env.ALLOW_LOCAL_HOSTS;
  process.env.ALLOW_LOCAL_HOSTS = "1";
  try {
    await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
    const bound = upstream.address();
    if (!bound || typeof bound === "string") throw new Error("Missing test server address");
    const origin = `http://127.0.0.1:${bound.port}`;
    await page.goto(web.loginUrl.value!);
    await expect(page.getByRole("treeitem", { name: "New session", exact: true })).toBeVisible();
    const id = await page.evaluate(async () =>
      (await import("/tests/workbench-workspace.fixture.ts")).createPersistedSession({
        send: false,
      }),
    );
    await expect(
      page.getByRole("heading", { name: "New conversation", exact: true }),
    ).toBeVisible();
    const input = page.getByRole("textbox", { name: "Message Harness" });
    await expect(input).toBeEditable();
    async function browserManager() {
      const load = createServerModuleLoader(web.vite);
      const runtime = await load<typeof import("../src/server/dev.ts")>("/src/server/dev.ts");
      const { BrowserSessionManager, BrowserSession } =
        await load<typeof import("@harness/browser")>("@harness/browser");
      const server = runtime.getServerScope();
      await server.ready();
      return { manager: server.get(BrowserSessionManager), BrowserSession };
    }

    const sessionId = `chat-${id}`;
    const first = await browserManager();
    const scope = await first.manager.ensureSession(sessionId);
    await scope.ready();
    await scope.get(first.BrowserSession).navigate(`${origin}/start`);
    await page.getByRole("button", { name: "Take Over", exact: true }).click();
    const allow = page.getByRole("button", { name: "Allow Agent", exact: true });
    await expect(allow).toBeVisible();
    await expect.poll(() => scope.isDisposed).toBe(true);
    const address = page.getByRole("textbox", { name: "Search DuckDuckGo or enter a URL" });
    await page
      .frameLocator(".harness-browser-iframe-host iframe")
      .getByRole("link", { name: "Open appendix" })
      .click();
    await expect(address).toHaveValue(`${origin}/appendix`);
    await expect(allow).toBeHidden();
    await page.getByRole("button", { name: "Close Appendix", exact: true }).click();
    await expect(allow).toBeVisible();
    await expect(address).toHaveValue(`${origin}/start`);
    const lastUrl = `${origin}/article?page=2#summary`;
    await address.fill(lastUrl);
    await address.press("Enter");
    const article = page
      .frameLocator(".harness-browser-iframe-host iframe")
      .getByText("Second page");
    await expect(article).toBeVisible();

    await web.vite.restart();
    await page.reload();
    await expect(input).toBeEditable({ timeout: 30_000 });
    await expect(address).toHaveValue(lastUrl);
    await expect(article).toBeVisible();
    await expect(allow).toBeVisible();
    const restored = await browserManager();
    await expect.poll(() => restored.manager.scopes.has(sessionId)).toBe(true);
    const paused = await restored.manager.ensureSession(sessionId);
    await paused.ready();
    expect(paused.get(restored.BrowserSession).url.value).toBe("");
    await expect(paused.get(restored.BrowserSession).navigate(`${origin}/blocked`)).rejects.toThrow(
      "Allow Agent",
    );
    await expect(address).toHaveValue(lastUrl);

    await allow.click();
    await expect.poll(() => paused.isDisposed).toBe(true);
    const resumed = await restored.manager.ensureSession(sessionId);
    await resumed.ready();
    expect(resumed.get(restored.BrowserSession).url.value).toBe(lastUrl);
    const other = await page.context().newPage();
    await other.goto(web.loginUrl.value!);
    await expect(other.getByRole("textbox", { name: "Message Harness" })).toBeEditable();
    await expect(other.getByRole("group", { name: "Browser navigation" })).toHaveCount(0);
    expect(resumed.isDisposed).toBe(false);
    await resumed.get(restored.BrowserSession).navigate(`${origin}/next`);
    await expect(address).toHaveValue(`${origin}/next`);
    await other.close();
  } finally {
    if (previous === undefined) delete process.env.ALLOW_LOCAL_HOSTS;
    else process.env.ALLOW_LOCAL_HOSTS = previous;
    upstream.close();
  }
});
