import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { bundleEsm } from "../../packages/bundler/src/index.ts";
import type { BrowserScreenshotOptions, BrowserScreenshotResult } from "../../packages/browser/src/index.ts";
import { ref } from "reactivity";
import { describe, expect, expectTypeOf, it } from "vite-plus/test";
import { createHttpFixtureServer } from "../helpers/test-lifecycle.ts";
import { brand, type Unbrand } from "../../packages/brand/src/index.ts";
import { BrowserAuthService } from "../../packages/browser-auth/src/index.ts";
import { BrowserAutofillService } from "../../packages/browser-auth/src/ui/autofill-client.ts";
import { BrowserAxService } from "../../packages/browser-ax/src/index.ts";
import { useBrowserTools } from "../../packages/browser-tools/src/setups.ts";
import type { AXNode } from "../../packages/browser-ax/src/contract.ts";
import { BrowserCookieService } from "../../packages/browser-cookie/src/index.ts";
import {
  BrowserProxyConfigToken,
  BrowserProxyService,
  BrowserSessionManager,
  BrowserUiBridgeService,
} from "../../packages/browser-proxy/src/index.ts";
import { BrowserSession } from "../../packages/browser-proxy/src/contract.ts";
import type { BrowserDialogEvent, EvalResult } from "../../packages/browser-proxy/src/contract.ts";
import { encodeOrigin as encodeOriginLabel } from "../../packages/browser-proxy/src/origin-codec.ts";
import { instrumentEvalTimeout } from "../../packages/browser-ast/src/index.ts";
import { rewriteCsp } from "../../packages/browser-proxy/src/rewriters.ts";
import { createDescriptor, inject, Scope, useServices } from "../../packages/di/src/index.ts";
import { TextBlock, ToolCallBlock, type ToolCallId } from "../../packages/llm/src/index.ts";
import { ToolCallService } from "../../packages/tool-call/src/index.ts";
import { SecretStorageService } from "../../packages/secret-storage/src/index.ts";
import { SessionStorageHost, SessionStorageService } from "../../packages/session-storage/src/index.ts";
import { SqliteService } from "../../packages/sqlite/src/index.ts";

const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test") as typeof import("@playwright/test");

function createTempDir(prefix: string): string {
  const artifacts = join(process.cwd(), "temp", "artifacts");
  mkdirSync(artifacts, { recursive: true });
  return mkdtempSync(join(artifacts, prefix));
}

function rawHttpGet(port: number, hostHeader: string, path = "/"): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { hostname: "127.0.0.1", port, path, method: "GET", headers: { Host: hostHeader }, timeout: 5000 },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }));
      },
    );
    req.on("error", reject);
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.end();
  });
}

function findAXNode(node: { readonly children?: readonly AXNode[] } | AXNode, pred: (n: AXNode) => boolean): AXNode | null {
  if ("role" in node && pred(node as AXNode)) return node as AXNode;
  for (const child of node.children ?? []) {
    const found = findAXNode(child, pred);
    if (found) return found;
  }
  return null;
}

describe("in-app-browser production packages E2E", () => {
  it("blocks SSRF targets (127.0.0.1, [::1], 169.254.169.254) with 403", async () => {
    const dir = createTempDir("in-app-browser-ssrf-");
    const dbPath = join(dir, "store.db");
    const scope = Scope.createRoot();
    try {
      scope.provide(createDescriptor(SqliteService, { path: dbPath }));
      scope.provide(createDescriptor(SecretStorageService, { profileId: "e2e-ssrf", key: new Uint8Array(32).fill(1) }));
      scope.provide(createDescriptor(BrowserCookieService));
      scope.provide(createDescriptor(BrowserProxyConfigToken, { port: 0, ssrf: { allowLocalHosts: false } }));
      scope.provide(createDescriptor(BrowserProxyService));
      await scope.ready();

      const proxy = scope.get(BrowserProxyService);
      const port = proxy.port.value;
      expect(port).toBeGreaterThan(0);

      for (const target of [
        "http://127.0.0.1:9222",
        "http://[::1]:3456",
        "http://169.254.169.254",
        "http://[::ffff:0:127.0.0.1]",
        "http://[64:ff9b::127.0.0.1]",
        "http://[2002:7f00:0001::]",
      ]) {
        const hostHeader = `${encodeOriginLabel(target)}.proxy.localhost:${port}`;
        const res = await rawHttpGet(port, hostHeader, "/");
        expect(res.status, `expected 403 for ${target}`).toBe(403);
      }
    } finally {
      const sqlite = scope.get(SqliteService);
      scope.dispose();
      await sqlite.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("persists encrypted cookies and credentials in SQLite and recovers cleanly in a fresh Scope", async () => {
    const dir = createTempDir("in-app-browser-persist-");
    const dbPath = join(dir, "store.db");
    const key = new Uint8Array(32).fill(42);
    const secretCookieVal = "super-secret-session-cookie-xyz987";
    const secretPassword = "MyUltraSecretPassword!2026";

    const scope1 = Scope.createRoot();
    let savedId = "";
    try {
      scope1.provide(createDescriptor(SqliteService, { path: dbPath }));
      scope1.provide(createDescriptor(SecretStorageService, { profileId: "e2e-persist", key }));
      scope1.provide(createDescriptor(BrowserCookieService));
      scope1.provide(createDescriptor(BrowserAuthService));
      await scope1.ready();

      const cookies = scope1.get(BrowserCookieService);
      const auth = scope1.get(BrowserAuthService);

      const syncRecords = cookies.setFromResponse("https://app.example.com/login", [
        `sid=${secretCookieVal}; Path=/; HttpOnly; Secure; SameSite=Lax`,
        "theme=dark; Path=/; SameSite=Lax",
      ]);
      expect(syncRecords.map((r) => r.name)).toEqual(["theme"]);
      expect(cookies.stats.value.total).toBe(2);
      // HttpOnly overwrite from client JS must be rejected
      expect(cookies.setFromClient("https://app.example.com/", "sid=hijacked; Path=/")).toBe(false);
      expect(cookies.getCookieHeader("https://app.example.com/dashboard")).toContain(`sid=${secretCookieVal}`);

      const summary = auth.saveCredential({
        origin: "https://app.example.com",
        username: "alice@example.com",
        password: secretPassword,
      });
      savedId = summary.id;
      expect(auth.listCredentials("https://app.example.com")).toHaveLength(1);
      expect(auth.listCredentials("https://evil-attacker.org")).toHaveLength(0);
      expect(auth.getCredential(savedId, "https://app.example.com")?.password).toBe(secretPassword);
      expect(auth.getCredential(savedId, "https://evil-attacker.org")).toBeNull();
      expect(auth.getCredential(savedId, "")).toBeNull();

      // Cross-tenant PSL isolation (evil.github.io must never see victim.github.io credentials)
      const ghVictim = auth.saveCredential({
        origin: "https://victim.github.io",
        username: "victim",
        password: "victim-gh-password",
      });
      expect(auth.listCredentials("https://evil.github.io")).toEqual([]);
      expect(auth.getCredential(ghVictim.id, "https://evil.github.io")).toBeNull();
      expect(auth.getCredential(ghVictim.id, "")).toBeNull();
      auth.deleteCredential(ghVictim.id);
    } finally {
      const sqlite1 = scope1.get(SqliteService);
      scope1.dispose();
      await sqlite1.close();
    }

    // Verify zero plaintext secrets stored in raw SQLite tables
    const rawDb = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const cookieRows = rawDb.prepare("SELECT value_enc FROM browser_cookies").all() as Array<{ value_enc: string }>;
      expect(cookieRows.length).toBeGreaterThanOrEqual(2);
      for (const row of cookieRows) {
        expect(row.value_enc).not.toContain(secretCookieVal);
        expect(row.value_enc).not.toContain("dark");
      }
      const credRows = rawDb.prepare("SELECT password_enc FROM browser_credentials").all() as Array<{ password_enc: string }>;
      expect(credRows.length).toBe(1);
      expect(credRows[0]?.password_enc).not.toContain(secretPassword);
    } finally {
      rawDb.close();
    }

    // Reopen in a fresh Scope and verify full decryption & recovery
    const scope2 = Scope.createRoot();
    try {
      scope2.provide(createDescriptor(SqliteService, { path: dbPath }));
      scope2.provide(createDescriptor(SecretStorageService, { profileId: "e2e-persist", key }));
      scope2.provide(createDescriptor(BrowserCookieService));
      scope2.provide(createDescriptor(BrowserAuthService));
      await scope2.ready();

      const cookies2 = scope2.get(BrowserCookieService);
      const auth2 = scope2.get(BrowserAuthService);
      expect(cookies2.stats.value.total).toBe(2);
      expect(cookies2.getCookieHeader("https://app.example.com/dashboard")).toContain(`sid=${secretCookieVal}`);
      expect(auth2.listCredentials()).toHaveLength(1);
      expect(auth2.getCredential(savedId, "https://app.example.com")?.password).toBe(secretPassword);
    } finally {
      const sqlite2 = scope2.get(SqliteService);
      scope2.dispose();
      await sqlite2.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function browserInvoker(sessionScope: Scope) {
    sessionScope.provide(ToolCallService);
    sessionScope.setup(() => useBrowserTools());
    const tools = sessionScope.get(ToolCallService);
    async function invoke(name: string, input: object) {
      const [result] = await tools.execute([
        ToolCallBlock.create({
          id: brand<ToolCallId>(crypto.randomUUID()),
          name,
          arguments: JSON.stringify(input),
        }),
      ]);
      const [summary, preview] = result!.content;
      return {
        error: result!.isError,
        text: summary instanceof TextBlock ? summary.text : "",
        preview: preview instanceof TextBlock ? preview.text : undefined,
      };
    }
    return invoke;
  }

  async function withChromium(
    run: (fixture: {
      page: import("@playwright/test").Page;
      session: BrowserSession;
      ax: BrowserAxService;
      autofill: BrowserAutofillService;
      invoke: ReturnType<typeof browserInvoker>;
      playwrightSession: BrowserSession & { navigateAfterInstall?: string };
      proxiedMockUrl: string;
    }) => Promise<void>,
  ) {
    const dir = createTempDir("in-app-browser-chromium-");
    const dbPath = join(dir, "store.db");

    // 1. Local mock upstream website (zero external internet flakiness)
    const mockHtml = `<!doctype html>
<html>
<head><meta charset="utf-8"><title>Mock App Home</title></head>
<body>
  <h1>Mock App</h1>
  <div id="dsd-host">
    <template shadowrootmode="closed">
      <button id="dsd-btn">Closed DSD Button</button>
    </template>
  </div>
  <form id="search-form" action="/results" method="GET">
    <label for="q-input">Search Query</label>
    <input id="q-input" name="q" type="search" placeholder="Type query..." />
    <button id="go-btn" type="submit">Run Search</button>
  </form>
  <p id="status-out"></p>
  <form id="verify" onsubmit="return false">
    <label>Security code<input required pattern="[0-9]{4}" aria-describedby="code-format"></label>
    <span id="code-format">Use four digits</span>
    <button>Verify code</button>
  </form>
  <main>
    <section aria-label="Account">
      <fieldset>
        <button id="replace">Replace me</button>
        <input readonly aria-label="Account ID" value="123">
        <input type="number" aria-label="Quantity" value="3">
        <button type="button" id="save-note">Save note</button>
        <div role="textbox" aria-label="Locked" contenteditable aria-readonly="true">Keep this</div>
        <div role="textbox" aria-label="Draft" contenteditable>Original draft</div>
        <textarea aria-label="Short note" maxlength="5">Hello</textarea>
        <input type="checkbox" aria-label="Subscribe">
        <select aria-label="Delivery">
          <option value="ship" disabled>Unavailable</option>
          <option value="pickup" selected>Pickup</option>
          <option value="ship" label="Courier">Internal delivery code</option>
        </select>
        <span tabindex="0">More actions</span>
      </fieldset>
    </section>
  </main>
  <script>
    window.__trustEvents = [];
    document.getElementById("go-btn").addEventListener("click", function(e) {
      var dynKey = "is" + "Trusted";
      window.__trustEvents.push({ dot: e.isTrusted, bracket: e["isTrusted"], dynamic: e[dynKey] });
    });
    window.__checkHostFn = function checkHost(ev) {
      return location.hostname + "|" + (window.top === window) + "|" + (ev ? ev.isTrusted : false);
    };
  </script>
</body>
</html>`;

    const mockResultsHtml = (q: string) => `<!doctype html>
<html style="background: #182030; color: white">
<head><meta charset="utf-8"><title>Results: ${q}</title></head>
<body><h1>Search Results for ${q}</h1><button>Clear results</button>
<a href="/csp-strict" target="_blank">Read result</a></body>
</html>`;

    const mockCspStrictHtml = `<!doctype html>
<html>
<head><meta charset="utf-8"><title>Strict CSP Page</title></head>
<body>
  <h1>Strict CSP</h1>
  <div role="status">Ready to read</div>
  <img src="x" onerror="window.__xssRan = true" />
  <script>window.__unnoncedRan = true;</script>
  <script nonce="site123">window.__legitNoncedRan = true;</script>
</body>
</html>`;

    const { url: mockOrigin } = await createHttpFixtureServer((req, res) => {
      const u = new URL(req.url || "/", "http://127.0.0.1");
      if (u.pathname === "/results") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(mockResultsHtml(u.searchParams.get("q") || ""));
        return;
      }
      if (u.pathname === "/csp-strict") {
        res.writeHead(200, {
          "content-type": "text/html; charset=utf-8",
          "x-frame-options": "DENY",
          "content-security-policy": "default-src 'self'; script-src 'nonce-site123'; frame-ancestors 'none'",
        });
        res.end(mockCspStrictHtml);
        return;
      }
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(mockHtml);
    });

    // 2. Minimal host app page on http://host.proxy.localhost:<hostPort>/
    const hostHtml = `<!doctype html>
<html>
<head><meta charset="utf-8"><title>Host Harness</title></head>
<body>
  <iframe id="frame" style="width:1280px;height:800px;border:0"
    sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads"></iframe>
  <script>
    const iframe = document.getElementById("frame");
    let currentProxyOrigin = "";
    let seq = 1;
    let mainPort = null;
    const framePorts = new Map();
    const pending = new Map();
    let readyResolvers = [];

    function attachPort(framePath, port) {
      const prev = framePorts.get(framePath);
      if (prev && prev !== port) {
        try { prev.close(); } catch {}
      }
      framePorts.set(framePath, port);
      if (framePath === "main") mainPort = port;
      port.onmessage = (ev) => {
        const d = ev.data;
        if (!d || typeof d !== "object") return;
        if (d.requestId && pending.has(d.requestId)) {
          const entry = pending.get(d.requestId);
          pending.delete(d.requestId);
          clearTimeout(entry.timer);
          entry.resolve(d);
        }
      };
      port.start();
    }

    window.addEventListener("message", (event) => {
      if (currentProxyOrigin && event.origin !== currentProxyOrigin) return;
      const d = event.data;
      if (!d || typeof d !== "object") return;
      if (d.type === "__proxy_frame_register" && event.ports && event.ports.length > 0) {
        const path = event.source === iframe.contentWindow ? "main" : "child";
        attachPort(path, event.ports[0]);
        return;
      }
      if (event.source !== iframe.contentWindow) return;
      if (d.type === "__proxy_ready") {
        const list = readyResolvers;
        readyResolvers = [];
        for (const fn of list) fn(d);
      }
    });

    function rpc(payload, timeoutMs = 4000, frameId = "main") {
      return new Promise((resolve, reject) => {
        const port = frameId === "main" ? mainPort : framePorts.get(frameId);
        if (!port) {
          reject(new Error("No MessagePort for frame " + frameId));
          return;
        }
        const requestId = "req_" + Date.now() + "_" + (seq++);
        const timer = setTimeout(() => {
          pending.delete(requestId);
          reject(new Error("RPC timeout: " + payload.type + " origin=" + currentProxyOrigin));
        }, timeoutMs);
        pending.set(requestId, { resolve, reject, timer });
        port.postMessage({ ...payload, requestId });
      });
    }

    window.__testHost = {
      async openProxyUrl(proxyUrl) {
        currentProxyOrigin = new URL(proxyUrl).origin;
        mainPort = null;
        await new Promise((resolve) => {
          iframe.onload = () => resolve();
          iframe.src = proxyUrl;
        });
      },
      waitForNextReady(timeoutMs = 5000) {
        return new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error("Timed out waiting for __proxy_ready")), timeoutMs);
          readyResolvers.push((d) => {
            clearTimeout(timer);
            resolve(d);
          });
        });
      },
      async evalCode(code, timeoutMs = 4000) {
        const res = await rpc({ type: "__proxy_eval", code }, timeoutMs);
        return { ok: Boolean(res.ok), value: res.value, error: res.error };
      },
      async ensureClientModule(moduleId, bundleCode) {
        const res = await rpc({ type: "__proxy_ensure_module", moduleId, bundleCode }, 4000);
        if (!res.ok) throw new Error(res.error?.message || "ensureClientModule failed");
      },
      async invokeFrame(frameId, code, args) {
        const res = await rpc({ type: "__proxy_invoke_frame", code, args }, 4000, frameId);
        return { ok: Boolean(res.ok), value: res.value, error: res.error };
      },
      async sendForgedPostMessageInvoke() {
        // Direct window.postMessage without the private MessageChannel port must be completely ignored.
        return new Promise((resolve) => {
          let gotReply = false;
          const onMsg = (ev) => {
            if (ev.data && ev.data.requestId === "forged_uxss_1") {
              gotReply = true;
            }
          };
          window.addEventListener("message", onMsg);
          iframe.contentWindow.postMessage(
            { type: "__proxy_invoke_frame", requestId: "forged_uxss_1", frameId: "main", code: "window.__uxssPwned = true" },
            currentProxyOrigin,
          );
          setTimeout(() => {
            window.removeEventListener("message", onMsg);
            resolve({ accepted: gotReply });
          }, 300);
        });
      },
    };
  </script>
</body>
</html>`;

    const { port: hostPort } = await createHttpFixtureServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(hostHtml);
    });
    const hostOrigin = `http://host.proxy.localhost:${hostPort}`;

    // 3. Boot full production DI Scope
    const scope = Scope.createRoot();
    const browser = await chromium.launch({ headless: true });
    try {
      scope.provide(createDescriptor(SqliteService, { path: dbPath }));
      scope.provide(createDescriptor(SecretStorageService, { profileId: "e2e-chromium", key: new Uint8Array(32).fill(9) }));
      scope.provide(createDescriptor(BrowserCookieService));
      scope.provide(createDescriptor(BrowserAuthService));
      scope.provide(
        createDescriptor(BrowserProxyConfigToken, {
          port: 0,
          hostOrigin,
          ssrf: { allowLocalHosts: true, blockedPorts: [hostPort] },
        }),
      );
      scope.provide(createDescriptor(BrowserProxyService));
      scope.provide(createDescriptor(BrowserSessionManager));
      scope.setup(() => {
        inject(BrowserSessionManager).hooks.setup.use((_, next) => {
          useServices([BrowserAxService, BrowserAutofillService]);
          next();
        });
      });
      await scope.ready();

      const proxy = scope.get(BrowserProxyService);
      const sessionManager = scope.get(BrowserSessionManager);
      const proxyPort = proxy.port.value;
      const sessionNonce = proxy.getSessionNonce();
      expect(proxy.toProxyUrl("https://example.com/")).toContain(
        `.${sessionNonce}.proxy.localhost:${proxyPort}/`,
      );
      const proxiedMockUrl = `http://${encodeOriginLabel(mockOrigin)}.${sessionNonce}.proxy.localhost:${proxyPort}/`;

      // Verify sessionNonce capability auth: requests without nonce or with wrong nonce are rejected with 403
      const unauthNoNonceRes = await fetch(`http://${encodeOriginLabel(mockOrigin)}.proxy.localhost:${proxyPort}/`);
      expect(unauthNoNonceRes.status).toBe(403);
      const unauthWrongNonceRes = await fetch(
        `http://${encodeOriginLabel(mockOrigin)}.s-00000000000000000000000000000000.proxy.localhost:${proxyPort}/`,
      );
      expect(unauthWrongNonceRes.status).toBe(403);

      const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
      const page = await context.newPage();
      const pageErrors: string[] = [];
      page.on("pageerror", (e) => pageErrors.push(String(e.message || e)));

      await page.goto(`${hostOrigin}/`, { waitUntil: "domcontentloaded" });
      await page.evaluate(
        (u) => (window as unknown as { __testHost: { openProxyUrl(u: string): Promise<void> } }).__testHost.openProxyUrl(u),
        proxiedMockUrl,
      );

      // Adapt Playwright host page into a BrowserSession and mount it in a child Scope
      const safeEvalHost = async <R>(fn: () => Promise<R>): Promise<R> => {
        try {
          return await fn();
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          throw new Error(msg.split("\n")[0] || "host eval failed");
        }
      };

      class PlaywrightBrowserSession extends BrowserSession {
        readonly id = "e2e-session-1";
        navigateAfterInstall?: string;
        readonly url = ref(mockOrigin + "/");
        readonly title = ref("Mock App Home");
        readonly loading = ref(false);
        readonly dialogs = ref<readonly BrowserDialogEvent[]>([]);
        readonly pendingDialog = ref<BrowserDialogEvent | null>(null);
        readonly lastHttpStatus = ref<number | null>(null);
        async goBack(): Promise<void> {}
        async goForward(): Promise<void> {}
        async handleDialog(): Promise<BrowserDialogEvent | null> {
          return null;
        }
        async uploadFiles(): Promise<number> {
          return 0;
        }
        async getConsoleLogs() {
          return [];
        }
        consumeOpenedSessions(): readonly string[] {
          return [];
        }

        async navigate(url: string): Promise<void> {
          await safeEvalHost(() =>
            page.evaluate(
              (u) => (window as unknown as { __testHost: { openProxyUrl(u: string): Promise<void> } }).__testHost.openProxyUrl(u),
              url,
            ),
          );
        }

        reload(): void {}

        async eval<T = unknown>(
          code: string,
          options?: { readonly frameId?: string; readonly args?: readonly unknown[]; readonly timeoutMs?: number },
        ): Promise<EvalResult<T>> {
          if (options?.frameId || options?.args !== undefined) {
            return await safeEvalHost(() =>
              page.evaluate(
                ({ f, c, a }) => (window as unknown as { __testHost: { invokeFrame(f: string, c: string, a?: readonly unknown[]): Promise<EvalResult<T>> } }).__testHost.invokeFrame(f, c, a),
                { f: options.frameId ?? "main", c: code, a: options.args },
              ),
            );
          }
          return await safeEvalHost(() =>
            page.evaluate(
              ({ c, t }) => (window as unknown as { __testHost: { evalCode(c: string, t?: number): Promise<EvalResult<T>> } }).__testHost.evalCode(c, t),
              { c: code, t: options?.timeoutMs },
            ),
          );
        }

        async ensureModule(moduleId: string, bundleCode: string): Promise<void> {
          await safeEvalHost(() =>
            page.evaluate(
              ({ id, code }) => (window as unknown as { __testHost: { ensureClientModule(id: string, code: string): Promise<void> } }).__testHost.ensureClientModule(id, code),
              { id: moduleId, code: bundleCode },
            ),
          );
          if (this.navigateAfterInstall) {
            const url = this.navigateAfterInstall;
            this.navigateAfterInstall = undefined;
            await this.navigate(url);
          }
        }

        async screenshot(options: BrowserScreenshotOptions = {}): Promise<BrowserScreenshotResult> {
          const entry = fileURLToPath(
            new URL("../../packages/browser-proxy/src/client/screenshot-module.ts", import.meta.url),
          );
          const bundled = await bundleEsm({ entry, platform: "browser" });
          const rawCode = Buffer.from(bundled.assets[bundled.entry]!.code)
            .toString("utf8")
            .replace(/\bexport\s*\{\s*\}\s*;?\s*$/, "");
          const code = `((__harnessPrivateRuntime) => {\n${rawCode}\n})(typeof __harnessProxyRuntime !== "undefined" ? __harnessProxyRuntime : typeof __harnessPrivateRuntime !== "undefined" ? __harnessPrivateRuntime : undefined);`;
          await this.ensureModule("browser-screenshot", code);
          let res = await this.eval<BrowserScreenshotResult | null>(
            `return __harnessModule("browser-screenshot")?.captureScreenshot(__args[0]) ?? null;`,
            { args: [options], timeoutMs: 20_000 },
          );
          if (res.ok && res.value === null) {
            await this.ensureModule("browser-screenshot", code);
            res = await this.eval<BrowserScreenshotResult | null>(
              `return __harnessModule("browser-screenshot")?.captureScreenshot(__args[0]) ?? null;`,
              { args: [options], timeoutMs: 20_000 },
            );
          }
          if (!res.ok || !res.value) {
            throw new Error(res.error?.message ?? "Failed to capture browser screenshot.");
          }
          return res.value;
        }
      }

      const playwrightSession = new PlaywrightBrowserSession();
      const sessionScope = sessionManager.createSession(playwrightSession);
      await sessionScope.ready();
      expect(sessionManager.activeScope.value).toBe(sessionScope);

      await run({
        page,
        session: sessionScope.get(BrowserSession),
        ax: sessionScope.get(BrowserAxService),
        autofill: sessionScope.get(BrowserAutofillService),
        invoke: browserInvoker(sessionScope),
        playwrightSession,
        proxiedMockUrl,
      });

      sessionManager.closeSession(playwrightSession.id);
      expect(sessionScope.isDisposed).toBe(true);
      expect(sessionManager.activeScope.value).toBeNull();

      expect(pageErrors).toEqual([]);
      await context.close();
    } finally {
      await browser.close();
      const sqlite = scope.get(SqliteService);
      scope.dispose();
      await sqlite.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it("runs real Chromium E2E: AST virtualization, fn.toString scrubbing, Declarative Shadow DOM AX snapshot, trusted act(), and STALE_REF", async () => {
    await withChromium(async (fixture) => {
      const { session, ax, autofill, page, invoke, playwrightSession, proxiedMockUrl } = fixture;
      // A. AST virtualization + fn.toString() scrubbing + $wd Proxy + nested destructuring + UXSS closure
      const astCheck = await session.eval<{
        topEqSelf: boolean;
        locationHost: string;
        dynLocationHost: string;
        evalUnicodeHost: string;
        fnSrc: string;
        runtimeExposed: boolean;
        docDestructHost: string;
        docDestructBody: string;
        nestedDestructHost: string;
      }>(`(() => {
        const dyn = "loc" + "ation";
        const { location: docLoc, body } = document;
        const { a: { location: nestedLoc } } = { a: window };
        return {
          topEqSelf: window.top === window,
          locationHost: location.hostname,
          dynLocationHost: window[dyn].hostname,
          evalUnicodeHost: eval("loc\\u0061tion.hostname"),
          fnSrc: window.__checkHostFn.toString(),
          runtimeExposed: "__harnessProxyRuntime" in window || typeof window.__harnessProxyRuntime !== "undefined",
          docDestructHost: docLoc.hostname,
          docDestructBody: body.tagName,
          nestedDestructHost: nestedLoc.hostname,
        };
      })()`);
      expect(astCheck.ok).toBe(true);
      expect(astCheck.value?.topEqSelf).toBe(true);
      expect(astCheck.value?.locationHost).toBe("127.0.0.1");
      expect(astCheck.value?.dynLocationHost).toBe("127.0.0.1");
      expect(astCheck.value?.evalUnicodeHost).toBe("127.0.0.1");
      expect(astCheck.value?.runtimeExposed).toBe(false);
      expect(astCheck.value?.docDestructHost).toBe("127.0.0.1");
      expect(astCheck.value?.docDestructBody).toBe("BODY");
      expect(astCheck.value?.nestedDestructHost).toBe("127.0.0.1");
      expect(astCheck.value?.fnSrc).toContain("location.hostname");
      for (const internalTok of ["__W", "__D", "$gw", "$sw", "$get", "$set", "$it"]) {
        expect(astCheck.value?.fnSrc).not.toContain(internalTok);
      }

      // Forged direct window.postMessage __proxy_invoke_frame must be completely ignored
      const forgedRes = await page.evaluate(() =>
        (window as unknown as { __testHost: { sendForgedPostMessageInvoke(): Promise<{ accepted: boolean }> } }).__testHost.sendForgedPostMessageInvoke(),
      );
      expect(forgedRes.accepted).toBe(false);
      const pwnCheck = await session.eval<boolean>("Boolean(window.__uxssPwned)");
      expect(pwnCheck.value).toBe(false);

      // Prelude scripts must be removed from DOM and fetch("/") must NOT receive prelude injection
      const leakCheck = await session.eval<{ preludeDomCount: number; fetchedHasPrelude: boolean }>(
        `(async () => {
          const text = await (await fetch("/")).text();
          return {
            preludeDomCount: document.querySelectorAll('script[data-proxy-prelude="1"]').length,
            fetchedHasPrelude: text.includes('data-proxy-prelude') || text.includes('__HARNESS_PROXY_CONFIG__'),
          };
        })()`,
      );
      expect(leakCheck.ok).toBe(true);
      expect(leakCheck.value?.preludeDomCount).toBe(0);
      expect(leakCheck.value?.fetchedHasPrelude).toBe(false);

      // B. Session-scoped BrowserAxService.observe() (zero session arg!) & BrowserAutofillService.detectLoginForms()
      const snapshot = await ax.observe();
      expect(snapshot.role).toBe("WebArea");
      expect(snapshot.meta.nodeCount).toBeGreaterThan(3);

      const detectedForms = await autofill.detectLoginForms();
      expect(detectedForms).toEqual([]);

      const dsdBtn = findAXNode(snapshot, (n) => n.role === "button" && n.name === "Closed DSD Button");
      expect(dsdBtn?.ref).toBeTruthy();

      const searchInput = findAXNode(snapshot, (n) => n.role === "searchbox" && n.name === "Search Query");
      const submitBtn = findAXNode(snapshot, (n) => n.role === "button" && n.name === "Run Search");
      expect(searchInput?.ref).toBeTruthy();
      expect(submitBtn?.ref).toBeTruthy();

      const replacement = findAXNode(snapshot, (node) => node.name === "Replace me");
      expect(replacement).toMatchObject({ role: "button", interactive: true });
      const account = findAXNode(snapshot, (node) => node.name === "Account ID")!;
      expect(await ax.act({ ref: account.ref!, action: "fill", value: "456" })).toMatchObject({
        ok: false,
        error: "READONLY",
      });
      expect(findAXNode(snapshot, (node) => node.name === "More actions")?.interactive).toBe(true);
      await session.eval(`document.getElementById("replace").outerHTML =
        '<button>New control</button><input type="password" aria-label="Secret" value="not-sent">' `);
      const latest = await ax.observe();
      expect(findAXNode(latest, (node) => node.name === "Secret")).toMatchObject({
        inputType: "password",
        value: "••••",
      });
      expect(findAXNode(latest, (node) => node.name === "New control")?.ref).not.toBe(
        replacement?.ref,
      );
      expect(findAXNode(latest, (node) => node.name === "Run Search")?.ref).toBe(submitBtn?.ref);
      expect(await ax.act({ action: "click", ref: replacement!.ref! })).toMatchObject({
        ok: false,
        error: "STALE_REF",
      });

      const controls = await invoke("browser_observe", { interactive: true });
      expect(controls.text).toContain('button "New control"');
      expect(controls.text).not.toContain("heading");
      expect(controls.text).not.toContain("not-sent");
      const quantity = findAXNode(snapshot, (node) => node.name === "Quantity")!.ref!;
      const invalid = await invoke("browser_act", { action: "fill", ref: quantity, value: "two" });
      expect(invalid.error).toBe(true);
      expect(invalid.text).toContain("Invalid number value");
      expect((await session.eval('document.querySelector("input[type=number]").value')).value).toBe(
        "3",
      );
      const delivery = findAXNode(snapshot, (node) => node.name === "Delivery")!.ref!;
      const select = (value: string) =>
        invoke("browser_act", { action: "select", ref: delivery, value });
      expect((await select("Courier")).error).toBeFalsy();
      expect((await session.eval('document.querySelector("select").selectedIndex')).value).toBe(2);
      const selection = await invoke("browser_observe", { query: "Courier" });
      expect(selection.text).toContain('combobox "Delivery" value="Courier"');
      expect(selection.text).toContain('option "Courier" selected');
      const unknown = await select("Express");
      expect(unknown.error).toBe(true);
      expect(unknown.text).toContain("Pickup");
      expect(unknown.text).toContain("Courier");
      expect(unknown.text).not.toContain("Unavailable");
      const large = await invoke("browser_eval", { code: '"word".repeat(10000)' });
      expect(large.text.length).toBeLessThan(16_000);
      expect(JSON.parse(large.text)).toMatchObject({ ok: true, truncated: true });
      await session.eval(`document.getElementById("q-input").addEventListener("input", (event) => {
        event.target.setAttribute("aria-invalid", "true");
        event.target.setAttribute("aria-errormessage", "query-error");
        document.body.insertAdjacentHTML("beforeend", '<p id="query-error">Enter three characters</p><div role="alert">Check the query</div><div aria-live="polite">Draft saved</div>');
      }, { once: true })`);
      const applied = await invoke("browser_act", {
        action: "fill",
        ref: searchInput!.ref,
        value: "\u4e2d\u6587",
        observe: "interactive",
      });
      expect(JSON.parse(applied.text)).toMatchObject({ ok: true, target: "Search Query" });
      expect(applied.preview).toContain('desc="Enter three characters"');
      expect(applied.preview).toContain("Check the query");
      expect(applied.preview).toContain("Draft saved");
      expect(applied.preview).not.toContain("Mock App");
      const rejected = await invoke("browser_act", { action: "click", ref: replacement!.ref });
      expect(rejected.error).toBe(true);
      expect(rejected.text).toContain("Observe again");
      await session.eval(`setTimeout(() => {
        document.getElementById("status-out").textContent = "Loading complete";
        document.body.insertAdjacentHTML("beforeend", "<p>Content row</p>".repeat(100));
      }, 50)`);
      const matched = await invoke("browser_observe", {
        waitForText: "Loading complete",
        query: "COMPLETE",
      });
      expect(matched.text).toContain('text "Loading complete"');
      expect(matched.text).not.toContain("Run Search");
      expect(matched.text).not.toContain("Timed out");
      const partial = await invoke("browser_observe", { query: "Content row", maxChars: 500 });
      const offset = Number(/offset=(\d+)/.exec(partial.text)?.[1]);
      expect(offset).toBeGreaterThan(0);
      const rest = await invoke("browser_observe", { query: "Content row", offset });
      expect((rest.text.match(/Content row/g) ?? []).length).toBe(100 - offset);
      await session.eval(`for (let i = 0; i < 160; i++) {
        document.body.insertAdjacentHTML("beforeend", "<button>Choose item " + i + "</button>");
      }`);
      const pageOfControls = await invoke("browser_act", {
        action: "hover",
        ref: searchInput!.ref,
        observe: "interactive",
      });
      expect(pageOfControls.preview).toContain("interactive=true");
      const nextOffset = Number(/offset=(\d+)/.exec(pageOfControls.preview!)?.[1]);
      const next = await invoke("browser_observe", { interactive: true, offset: nextOffset });
      const shown = pageOfControls.preview!.match(/Choose item \d+/g)!.length;
      expect(next.text).toContain(`button "Choose item ${shown}"`);
      expect(next.text).not.toContain(`button "Choose item ${shown - 1}"`);

      // C. Session-scoped BrowserAxService.act() (zero session arg!): fill + trusted click + navigation + STALE_REF
      const fillRes = await ax.act({ ref: searchInput!.ref!, action: "fill", value: "WebAssembly" });
      expect(fillRes.ok).toBe(true);

      // Prevent form submit on first click test so we can read __trustEvents, then allow submit
      await session.eval(`(() => {
        const form = document.getElementById("search-form");
        window.__allowSubmit = false;
        form.addEventListener("submit", (e) => { if (!window.__allowSubmit) e.preventDefault(); });
        window.__submits = 0;
        form.addEventListener("submit", (e) => {
          window.__submits++;
          window.__submitter = e.submitter?.id;
        });
        window.__saves = 0;
        const save = document.getElementById("save-note");
        save.addEventListener("click", () => window.__saves++);
        save.addEventListener("keydown", (e) => e.preventDefault(), { once: true });
        document.getElementById("q-input").addEventListener("keypress", (e) => e.preventDefault(), { once: true });
      })()`);

      const enter = { action: "press", key: "Enter", ref: searchInput!.ref! } as const;
      expect((await ax.act(enter)).ok).toBe(true);
      expect((await session.eval("window.__submits")).value).toBe(0);
      expect((await ax.act(enter)).ok).toBe(true);
      expect((await session.eval("window.__submits")).value).toBe(1);
      expect((await session.eval("window.__submitter")).value).toBe("go-btn");
      await session.eval('document.getElementById("go-btn").disabled = true');
      await ax.act(enter);
      expect((await session.eval("window.__submits")).value).toBe(1);
      await session.eval('document.getElementById("go-btn").disabled = false');

      const save = findAXNode(snapshot, (node) => node.name === "Save note")!.ref!;
      const activate = { action: "press", key: "Enter", ref: save } as const;
      await ax.act(activate);
      expect((await session.eval("window.__saves")).value).toBe(0);
      await ax.act(activate);
      expect((await session.eval("window.__saves")).value).toBe(1);
      const subscribe = findAXNode(snapshot, (node) => node.name === "Subscribe")!.ref!;
      const checked = await invoke("browser_act", { action: "press", key: " ", ref: subscribe });
      expect(checked.error).toBeFalsy();
      expect(
        (await session.eval('document.querySelector("input[type=checkbox]").checked')).value,
      ).toBe(true);

      const agentClickRes = await ax.act({ ref: submitBtn!.ref!, action: "click" });
      expect(agentClickRes.ok).toBe(true);

      const trustComparison = await session.eval<{
        afterAgent: Array<{ dot: boolean; bracket: boolean; dynamic: boolean }>;
        afterGuest: Array<{ dot: boolean; bracket: boolean; dynamic: boolean }>;
      }>(`(() => {
        const afterAgent = window.__trustEvents.slice();
        document.getElementById("go-btn").dispatchEvent(new MouseEvent("click", { bubbles: true }));
        const afterGuest = window.__trustEvents.slice(afterAgent.length);
        return { afterAgent, afterGuest };
      })()`);
      expect(trustComparison.ok).toBe(true);
      expect(trustComparison.value?.afterAgent[0]).toEqual({ dot: true, bracket: true, dynamic: true });
      expect(trustComparison.value?.afterGuest[0]).toEqual({ dot: false, bracket: false, dynamic: false });

      // Now allow submit and click again via BrowserAxService.act() -> deterministic __proxy_ready wait
      await session.eval(`window.__allowSubmit = true;`);
      const nextReady = page.evaluate(() =>
        (window as unknown as { __testHost: { waitForNextReady(ms?: number): Promise<unknown> } }).__testHost.waitForNextReady(5000),
      );
      const navClickRes = await ax.act({ ref: submitBtn!.ref!, action: "click" });
      expect(navClickRes.ok).toBe(true);
      await nextReady;

      const afterNav = await session.eval<{ title: string; pathname: string }>(`({ title: document.title, pathname: location.pathname })`);
      expect(afterNav.ok).toBe(true);
      expect(afterNav.value?.title).toBe("Results: WebAssembly");
      expect(afterNav.value?.pathname).toBe("/results");

      // Stale ref check after navigation
      const staleRes = await ax.act({ ref: submitBtn!.ref!, action: "click" });
      expect(staleRes.ok).toBe(false);
      if (!staleRes.ok) {
        expect(staleRes.error).toBe("STALE_REF");
      }
      const results = await ax.observe();
      const clear = findAXNode(results, (node) => node.name === "Clear results");
      expect(clear?.ref).toBeTruthy();
      expect(clear?.ref).not.toBe(dsdBtn!.ref);
      expect(await ax.act({ action: "click", ref: dsdBtn!.ref! })).toMatchObject({
        ok: false,
        error: "STALE_REF",
      });

      const shot = await session.screenshot({ format: "png" });
      const corner = await page.evaluate(async (data) => {
        const image = new Image();
        image.src = `data:image/png;base64,${data}`;
        await image.decode();
        const canvas = document.createElement("canvas");
        const ctx = canvas.getContext("2d")!;
        ctx.drawImage(image, 0, 0);
        return Array.from(ctx.getImageData(0, 0, 1, 1).data);
      }, shot.data);
      expect(corner).toEqual([24, 32, 48, 255]);

      const link = findAXNode(results, (node) => node.name === "Read result")!;
      await session.eval(`document.querySelector("a").addEventListener("click", (event) => {
        event.preventDefault();
      }, { once: true })`);
      await ax.act({ action: "press", ref: link.ref!, key: "Enter" });
      expect((await session.eval('document.querySelector("a").target')).value).toBe("_blank");
      expect((await ax.act({ action: "click", ref: link.ref! })).ok).toBe(true);
      const resultPage = page.frameLocator("iframe").getByRole("heading", { name: "Strict CSP" });
      await expect.poll(() => resultPage.isVisible(), { timeout: 3000 }).toBe(true);
      expect(page.context().pages()).toHaveLength(1);

      // C2. Strict CSP preservation (nonce + frame-ancestors + no unsafe-eval):
      // Upstream CSP blocks injected un-nonced script & img onerror XSS, runs nonced script,
      // allows host embedding, and still lets Harness session.eval() run via private preludeNonce fallback.
      const cspUrl = `${proxiedMockUrl}csp-strict`;
      const cspReady = page.evaluate(() =>
        (window as unknown as { __testHost: { waitForNextReady(ms?: number): Promise<unknown> } }).__testHost.waitForNextReady(5000),
      );
      const opened = await invoke("browser_navigate", { url: cspUrl });
      await cspReady;
      expect(opened.preview).toContain('heading "Strict CSP"');
      expect(opened.preview).toContain("Ready to read");

      const cspCheck = await session.eval<{
        title: string;
        legitNoncedRan: boolean;
        unnoncedRan: boolean;
        xssRan: boolean;
      }>(`({
        title: document.title,
        legitNoncedRan: Boolean(window.__legitNoncedRan),
        unnoncedRan: Boolean(window.__unnoncedRan),
        xssRan: Boolean(window.__xssRan),
      })`);
      expect(cspCheck.ok).toBe(true);
      expect(cspCheck.value?.title).toBe("Strict CSP Page");
      expect(cspCheck.value?.legitNoncedRan).toBe(true);
      expect(cspCheck.value?.unnoncedRan).toBe(false);
      expect(cspCheck.value?.xssRan).toBe(false);
      const fallback = await invoke("browser_observe", { mode: "screenshot" });
      expect(fallback.error).toBeFalsy();
      expect(fallback.text).toContain("Screenshot unavailable");
      expect(fallback.text).toContain('heading "Strict CSP"');
      expect(fallback.text).not.toContain("cssRules");

      // Navigation can commit between installing the reader and evaluating it.
      playwrightSession.navigateAfterInstall = proxiedMockUrl;
      const redirected = await ax.observe();
      expect(redirected.meta.title).toBe("Mock App Home");
      expect(findAXNode(redirected, (node) => node.name === "Run Search")?.ref).toBeTruthy();
      playwrightSession.navigateAfterInstall = `${proxiedMockUrl}results?q=redirect`;
      expect((await session.screenshot()).title).toBe("Results: redirect");
      playwrightSession.navigateAfterInstall = cspUrl;
      expect(await ax.act({ action: "press", key: "Enter" })).toMatchObject({
        ok: false,
        error: "STALE_REF",
      });
    });
  }, 60_000);

  it("shows native validation feedback until corrected and omits password errors", async () => {
    await withChromium(async ({ session, ax, invoke }) => {
      const snapshot = await ax.observe();
      const codeField = findAXNode(
        snapshot,
        (node) => node.role === "textbox" && node.name === "Security code",
      )!;
      expect(codeField.invalid).toBeUndefined();
      await session.eval(`(() => {
        const secret = document.createElement("input");
        secret.type = "password";
        secret.value = "not-sent";
        document.querySelector("#verify").append(secret);
        secret.setCustomValidity('Rejected: ' + secret.value);
      })()`);
      const submitted = await invoke("browser_act", {
        action: "click",
        ref: findAXNode(snapshot, (node) => node.name === "Verify code")!.ref,
        observe: "interactive",
      });
      const hint = await session.eval<string>(
        'document.querySelector("#verify input").validationMessage',
      );
      expect(hint.value).toBeTruthy();
      expect(submitted.preview).toContain(`desc="Use four digits ${hint.value}"`);
      expect(submitted.preview).toContain("required invalid");
      expect(submitted.preview).not.toContain("not-sent");
      await session.eval('document.querySelector("input[type=password]").setCustomValidity("")');
      const corrected = await invoke("browser_act", {
        action: "fill",
        ref: codeField.ref,
        value: "2468",
        observe: "interactive",
      });
      expect(corrected.error, corrected.text).toBeFalsy();
      expect(corrected.preview).toContain('value="2468" desc="Use four digits" required');
      expect(corrected.preview).not.toContain(hint.value);
      expect(corrected.preview).not.toContain("required invalid");
    });
  }, 60_000);

  it("respects protected edits and preserves whitespace in compact form previews", async () => {
    await withChromium(async ({ session, ax, invoke }) => {
      const snapshot = await ax.observe();
      const note = (name: string, value: string) =>
        invoke("browser_act", {
          action: "fill",
          ref: findAXNode(snapshot, (node) => node.name === name)!.ref,
          value,
        });
      await session.eval(`document.querySelector('[aria-label="Draft"]').addEventListener(
        'beforeinput', (event) => event.preventDefault(), { once: true },
      )`);
      const locked = await note("Locked", "Replacement");
      const cancelled = await note("Draft", "Replacement");
      const tooLong = await note("Short note", "123456");
      expect(locked.text).toContain("READONLY");
      expect(cancelled.text).toContain("cancelled the edit");
      expect(tooLong.text).toContain("5 characters");
      const readNotes = async () =>
        (
          await session.eval(`Array.from(document.querySelectorAll('main [contenteditable], main textarea'),
          (el) => el.value ?? el.textContent)`)
        ).value;
      expect(await readNotes()).toEqual(["Keep this", "Original draft", "Hello"]);
      expect((await note("Draft", "Updated")).error).toBeFalsy();
      expect((await note("Short note", "12345")).error).toBeFalsy();
      expect(await readNotes()).toEqual(["Keep this", "Updated", "12345"]);
      const shortNote = findAXNode(snapshot, (node) => node.name === "Short note")!.ref!;
      const whitespace = " A\n\t ";
      const readBack = await invoke("browser_act", {
        action: "fill",
        ref: shortNote,
        value: whitespace,
        observe: "interactive",
      });
      expect(readBack.preview).toContain(
        `textbox "Short note" value=${JSON.stringify(whitespace)}`,
      );
      expect(readBack.preview).toContain('text "Updated"');
    });
  }, 60_000);

  it("edits the selected text without splitting characters or overriding cancelled keys", async () => {
    await withChromium(async ({ session, ax, invoke }) => {
      const snapshot = await ax.observe();
      const shortNote = findAXNode(snapshot, (node) => node.name === "Short note")!.ref!;
      const fill = (value: string) =>
        invoke("browser_act", { action: "fill", ref: shortNote, value });
      await fill("12345");
      const press = async (key: string) => {
        const result = await ax.act({ ref: shortNote, action: "press", key });
        expect(result.ok).toBe(true);
        return (await session.eval('document.querySelector("textarea").value')).value;
      };
      await session.eval('document.querySelector("textarea").setSelectionRange(1, 4)');
      expect(await press("\u4f60")).toBe("1\u4f605");
      expect(await press("Space")).toBe("1\u4f60 5");
      expect(await press("Backspace")).toBe("1\u4f605");
      expect(await press("Enter")).toBe("1\u4f60\n5");
      expect(await press("Delete")).toBe("1\u4f60\n");
      await session.eval(`document.querySelector("textarea").addEventListener(
        "beforeinput", (event) => event.preventDefault(), { once: true },
      )`);
      expect(await press("Backspace")).toBe("1\u4f60\n");
      expect(await press("Backspace")).toBe("1\u4f60");
      expect(await press("🌱")).toBe("1\u4f60🌱");
      expect(await press("🌱")).toBe("1\u4f60🌱");
      expect(await press("Backspace")).toBe("1\u4f60");
      await fill("e\u0301");
      expect(await press("Backspace")).toBe("");
      await session.eval(`document.querySelector("textarea").addEventListener(
        "keydown", (event) => event.preventDefault(), { once: true },
      )`);
      expect(await press("x")).toBe("");
      expect(
        (await ax.act({ ref: shortNote, action: "press", key: "k", modifiers: { ctrl: true } }))
          .ok,
      ).toBe(true);
      expect((await session.eval('document.querySelector("textarea").value')).value).toBe("");
    });
  }, 60_000);

  it("blocks old refs behind a modal and honors cancelled or disallowed dismissal", async () => {
    await withChromium(async ({ session, ax, invoke }) => {
      const snapshot = await ax.observe();
      const shortNote = findAXNode(snapshot, (node) => node.name === "Short note")!.ref!;
      const overwrite = () =>
        invoke("browser_act", { action: "fill", ref: shortNote, value: "wrong" });
      await session.eval(`(() => {
        const modal = document.createElement("dialog");
        modal.setAttribute("aria-label", "Confirm edit");
        modal.innerHTML = "<button>Keep editing</button>";
        modal.addEventListener("cancel", (event) => event.preventDefault(), { once: true });
        document.body.append(modal);
        modal.showModal();
      })()`);
      const blocked = await overwrite();
      expect(blocked.error, blocked.text).toBe(true);
      expect(blocked.text).toContain("OCCLUDED");
      expect(
        await ax.act({ action: "fill", ref: shortNote, value: "wrong", force: true }),
      ).toMatchObject({ ok: false, error: "OCCLUDED" });
      expect((await session.eval('document.querySelector("textarea").value')).value).toBe("Hello");
      const escape = () =>
        invoke("browser_act", { action: "press", key: "Escape", observe: "interactive" });
      const held = await escape();
      expect(held.preview).toContain('dialog "Confirm edit"');
      expect(held.preview).not.toContain("Short note");
      await session.eval('document.querySelector("dialog").setAttribute("closedby", "none")');
      expect((await escape()).preview).toContain('dialog "Confirm edit"');
      await session.eval('document.querySelector("dialog").removeAttribute("closedby")');
      const dismissed = await escape();
      expect(dismissed.preview).not.toContain("Confirm edit");
      expect(dismissed.preview).toContain("Short note");
      await session.eval('document.querySelector("main").inert = true');
      expect((await overwrite()).error).toBe(true);
      await session.eval('document.querySelector("main").inert = false');
      expect((await session.eval('document.querySelector("textarea").value')).value).toBe("Hello");
    });
  }, 60_000);

  it("respects dialogs and inactive ancestors across embedded forms", async () => {
    await withChromium(async ({ session, ax }) => {
      await session.eval(`(() => {
        const host = document.createElement("div");
        document.querySelector("main").append(host);
        host.attachShadow({ mode: "open" }).innerHTML = '<input aria-label="Custom note"><dialog aria-label="Confirm custom edit"><button>Confirm</button></dialog>';
        const frame = document.createElement("iframe");
        document.querySelector("main").append(frame);
        frame.contentDocument.body.innerHTML = '<input aria-label="Embedded note"><dialog aria-label="Confirm note"><button>Confirm</button></dialog>';
        const modal = document.createElement("dialog");
        modal.innerHTML = "<button>Continue</button>";
        document.body.append(modal);
      })()`);
      const snapshot = await ax.observe();
      const custom = findAXNode(snapshot, (node) => node.name === "Custom note")!.ref!;
      const embedded = findAXNode(snapshot, (node) => node.name === "Embedded note")!.ref!;
      const write = (ref: string) => ax.act({ action: "fill", ref, value: "Updated" });
      await session.eval('document.querySelector("main").inert = true');
      expect(await write(custom)).toMatchObject({ ok: false, error: "DISABLED" });
      expect(await write(embedded)).toMatchObject({ ok: false, error: "DISABLED" });
      await session.eval('document.querySelector("main").inert = false');
      await session.eval('document.querySelector("dialog").showModal()');
      expect(await write(embedded)).toMatchObject({ ok: false, error: "OCCLUDED" });
      await session.eval('document.querySelector("dialog").close()');
      const shown = await session.eval(
        'document.querySelector("main > div").shadowRoot.querySelector("dialog").showModal()',
      );
      expect(shown.ok, shown.error?.message).toBe(true);
      expect(await write(embedded)).toMatchObject({ ok: false, error: "OCCLUDED" });
      const customModal = await ax.observe();
      expect(findAXNode(customModal, (node) => node.name === "Confirm custom edit")).not.toBeNull();
      expect(findAXNode(customModal, (node) => node.name === "Custom note")).toBeNull();
      await ax.act({ action: "press", key: "Escape" });
      const child = 'document.querySelector("iframe").contentDocument';
      expect((await session.eval(`${child}.querySelector("input").value`)).value).toBe("");
      await session.eval(`${child}.querySelector("dialog").showModal()`);
      const modal = await ax.observe();
      expect(findAXNode(modal, (node) => node.name === "Confirm note")).not.toBeNull();
      expect(findAXNode(modal, (node) => node.name === "Embedded note")).toBeNull();
      expect(await write(custom)).toMatchObject({ ok: true });
      await session.eval(`${child}.querySelector("dialog").close()`);
      await ax.observe();
      expect(await write(embedded)).toMatchObject({ ok: true });
      await session.eval('document.querySelector("iframe").remove()');
      expect(await write(embedded)).toMatchObject({ ok: false, error: "STALE_REF" });
    });
  }, 60_000);

  it("bridges Server <-> UI via BrowserUiBridgeService: ensureActiveSession, auto child Scope with BrowserAxService, snapshot & act dispatch", async () => {
    const dir = createTempDir("in-app-browser-ui-bridge-");
    const dbPath = join(dir, "store.db");
    const scope = Scope.createRoot();
    const ac = new AbortController();
    try {
      scope.provide(createDescriptor(SqliteService, { path: dbPath }));
      scope.provide(createDescriptor(SecretStorageService, { profileId: "e2e-bridge", key: new Uint8Array(32).fill(5) }));
      scope.provide(createDescriptor(BrowserCookieService));
      scope.provide(createDescriptor(BrowserProxyConfigToken, { port: 0 }));
      scope.provide(createDescriptor(BrowserProxyService));
      scope.provide(createDescriptor(BrowserSessionManager));
      scope.provide(createDescriptor(BrowserUiBridgeService));
      scope.setup(() => {
        const bridge = inject(BrowserUiBridgeService);
        const manager = inject(BrowserSessionManager);
        manager.useOpener((id) => bridge.ensureActiveSession(undefined, id));
        manager.hooks.setup.use((_, next) => {
          useServices([BrowserAxService]);
          next();
        });
      });
      await scope.ready();

      const uiBridge = scope.get(BrowserUiBridgeService);
      const sessionManager = scope.get(BrowserSessionManager);

      const dispatchedTypes: string[] = [];
      const moduleTransfers: boolean[] = [];
      let cached = false;
      const grants: (string | undefined)[] = [];
      const targets: (string | undefined)[] = [];
      const stream = uiBridge.connectCommandStream(ac.signal);

      // Background simulated UI client consuming BrowserUiBridgeStreamContract commands
      const consumerDone = (async () => {
        for await (const cmd of stream) {
          dispatchedTypes.push(cmd.type);
          grants.push(cmd.agentGrant);
          targets.push(cmd.sessionId);
          if (cmd.type === "openTab") {
            const url = typeof cmd.payload?.url === "string" ? cmd.payload.url : "";
            uiBridge.registerSession({ sessionId: cmd.sessionId!, agentGrant: "first", url, title: "Simulated Tab" });
            uiBridge.reportCommandResult({ commandId: cmd.commandId, ok: true });
          } else if (cmd.type === "ensureModule") {
            const sent = typeof cmd.payload?.code === "string";
            moduleTransfers.push(sent);
            cached ||= sent;
            uiBridge.reportCommandResult({ commandId: cmd.commandId, ok: true, value: cached });
          } else if (cmd.type === "eval") {
            const code = String(cmd.payload?.code ?? "");
            if (code.includes("buildAXTree")) {
              uiBridge.reportCommandResult({
                commandId: cmd.commandId,
                ok: true,
                value: {
                  role: "WebArea",
                  name: "Simulated Tab",
                  children: [{ role: "button", ref: "e1", name: "Continue" }],
                  meta: { url: "https://example.com/", title: "Simulated Tab", nodeCount: 2, refCount: 1, epoch: 1, durationMs: 1.2 },
                },
              });
            } else if (code.includes("performAction")) {
              uiBridge.reportCommandResult({
                commandId: cmd.commandId,
                ok: true,
                value: { ok: true, ref: "e1", action: "click" },
              });
            } else {
              uiBridge.reportCommandResult({ commandId: cmd.commandId, ok: true, value: "ok" });
            }
          } else {
            uiBridge.reportCommandResult({ commandId: cmd.commandId, ok: true });
          }
        }
      })();

      // Allow the stream consumer to subscribe to listeners
      await Promise.resolve();
      expect(uiBridge.hasConnectedClient).toBe(true);

      // 1. ensureActiveSession opens a UI tab and creates a child Scope automatically
      const sessionScope = await uiBridge.ensureActiveSession("https://example.com/", "ui-tab-1");
      await sessionScope.ready();
      expect(sessionManager.activeSessionId.value).toBe("ui-tab-1");
      expect(sessionScope.get(BrowserSession).url.value).toBe("https://example.com/");

      // 2. snapshot() and act() dispatch through BrowserUiBridgeService cleanly
      const ax = sessionScope.get(BrowserAxService);
      const snapshot = await ax.observe();
      expect(snapshot.role).toBe("WebArea");
      expect(snapshot.children[0]).toMatchObject({ role: "button", ref: "e1", name: "Continue" });

      const actRes = await ax.act({ ref: "e1", action: "click" });
      expect(actRes).toEqual({ ok: true, ref: "e1", action: "click" });
      expect(dispatchedTypes).toEqual(["openTab", "ensureModule", "eval", "ensureModule", "eval"]);

      expect(grants).toEqual([undefined, "first", "first", "first", "first"]);
      expect(moduleTransfers).toEqual([true, false]);
      cached = false;
      await ax.observe();
      expect(moduleTransfers).toEqual([true, false, false, true]);

      const other = await uiBridge.ensureActiveSession("https://other.example/", "ui-tab-2");
      expect(other).not.toBe(sessionScope);
      expect(await uiBridge.ensureActiveSession(undefined, "ui-tab-1")).toBe(sessionScope);

      // Take Over invalidates pending work and already resolved session references.
      const oldSession = sessionScope.get(BrowserSession);
      const pending = oldSession.eval("1");
      const paused = uiBridge.registerSession({ sessionId: "ui-tab-1", agentGrant: null });
      await paused.ready();
      await expect(pending).rejects.toThrow(/revoked/);
      expect(sessionScope.isDisposed).toBe(true);
      const blocked = paused.get(BrowserSession);
      await expect(blocked.eval("1")).rejects.toThrow(/revoked/);
      await expect(blocked.navigate("https://example.com/")).rejects.toThrow(/revoked/);
      await expect(blocked.ensureModule("ax", "")).rejects.toThrow(/revoked/);
      expect(await uiBridge.ensureActiveSession(undefined, "ui-tab-1")).toBe(paused);
      expect((await other.get(BrowserSession).eval("1")).ok).toBe(true);
      const resumed = uiBridge.registerSession({ sessionId: "ui-tab-1", agentGrant: "second" });
      await resumed.ready();
      await expect(oldSession.eval("1")).rejects.toThrow(/revoked/);
      await expect(blocked.eval("1")).rejects.toThrow(/revoked/);
      expect((await resumed.get(BrowserSession).eval("1")).ok).toBe(true);
      expect(grants.at(-1)).toBe("second");
      await expect(uiBridge.dispatchCommand({
        type: "reload", sessionId: "ui-tab-1", agentGrant: "first",
      })).rejects.toThrow(/revoked/);

      uiBridge.unregisterSession("ui-tab-2");
      uiBridge.unregisterSession("ui-tab-1");
      expect(resumed.isDisposed).toBe(true);
      expect(sessionManager.activeScope.value).toBeNull();

      // Two tool registrations must keep their own tab when the foreground tab changes.
      async function createChat(id: string) {
        const chat = scope.createChild({ id });
        chat.provide(ToolCallService);
        chat.setup(() => useBrowserTools());
        await chat.ready();
        const tools = chat.get(ToolCallService);
        return async (name: string, input: Record<string, string>) => {
          const [result] = await tools.execute([
            ToolCallBlock.create({
              id: brand<ToolCallId>(crypto.randomUUID()),
              name,
              arguments: JSON.stringify(input),
            }),
          ]);
          return result!.isError;
        };
      }
      const chatA = await createChat("chat-a");
      const chatB = await createChat("chat-b");
      expect(await chatA("browser_navigate", { url: "https://a.example/" })).toBe(false);
      const tabA = targets.at(-1)!;
      expect(await chatB("browser_eval", { code: "1" })).toBe(true);
      expect(await chatB("browser_navigate", { url: "https://b.example/" })).toBe(false);
      const tabB = targets.at(-1)!;
      expect(tabB).not.toBe(tabA);
      const beforeForeign = targets.length;
      expect(await chatB("browser_eval", { tabId: tabA, code: "1" })).toBe(true);
      expect(await chatB("browser_navigate", { tabId: tabA, url: "https://b.example/" })).toBe(
        true,
      );
      expect(targets).toHaveLength(beforeForeign);
      expect(await chatA("browser_eval", { code: "1" })).toBe(false);
      expect(targets.at(-1)).toBe(tabA);
      uiBridge.registerSession({ sessionId: tabA, agentGrant: null });
      const count = targets.length;
      expect(await chatA("browser_navigate", { url: "https://a.example/" })).toBe(true);
      expect(targets.length).toBe(count);
      expect(await chatB("browser_eval", { code: "1" })).toBe(false);
      expect(targets.at(-1)).toBe(tabB);

      ac.abort();
      await consumerDone;
    } finally {
      ac.abort();
      const sqlite = scope.get(SqliteService);
      scope.dispose();
      await sqlite.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("supports custom BrowserSessionManager.useOpener and native BrowserSession.screenshot without BrowserProxyService", async () => {
    const scope = Scope.createRoot();
    try {
      class FakeSession extends BrowserSession {
        readonly id: string;
        readonly url = ref("about:blank");
        readonly title = ref("");
        readonly loading = ref(false);
        readonly dialogs = ref([]);
        readonly pendingDialog = ref<BrowserDialogEvent | null>(null);
        readonly lastHttpStatus = ref<number | null>(null);
        async goBack(): Promise<void> {}
        async goForward(): Promise<void> {}
        async handleDialog(): Promise<BrowserDialogEvent | null> {
          return null;
        }
        async uploadFiles(): Promise<number> {
          return 0;
        }
        async getConsoleLogs() {
          return [];
        }
        consumeOpenedSessions(): readonly string[] {
          return [];
        }
        constructor(id: string) {
          super();
          this.id = id;
        }
        async navigate(targetUrl: string): Promise<void> {
          this.url.value = targetUrl;
          this.title.value = "Backend Page";
        }
        reload(): void {}
        async eval<T = unknown>(): Promise<{ ok: boolean; value?: T }> {
          return { ok: true, value: undefined as T };
        }
        async ensureModule(): Promise<void> {}
        async screenshot() {
          return {
            mimeType: "image/jpeg" as const,
            data: "ZmFrZQ==",
            width: 800,
            height: 600,
            url: this.url.value,
            title: this.title.value,
          };
        }
      }

      scope.provide(createDescriptor(BrowserSessionManager));
      scope.provide(ToolCallService);
      scope.setup(() => {
        const mgr = inject(BrowserSessionManager);
        mgr.useOpener(async (id) => {
          const tabId = id ?? "fake-1";
          return mgr.getScope(tabId) ?? mgr.createSession(new FakeSession(tabId), { id: tabId });
        });
        mgr.hooks.setup.use((_, next) => {
          useServices([BrowserAxService]);
          next();
        });
        useBrowserTools();
      });
      await scope.ready();

      const tools = scope.get(ToolCallService);
      const [navRes] = await tools.execute([
        ToolCallBlock.create({
          id: brand<ToolCallId>(crypto.randomUUID()),
          name: "browser_navigate",
          arguments: JSON.stringify({ url: "https://example.org/" }),
        }),
      ]);
      expect(navRes!.isError).toBe(false);
      expect((navRes!.content[0] as { text: string }).text).toContain("Backend Page");

      const [obsRes] = await tools.execute([
        ToolCallBlock.create({
          id: brand<ToolCallId>(crypto.randomUUID()),
          name: "browser_observe",
          arguments: JSON.stringify({ mode: "screenshot" }),
        }),
      ]);
      expect(obsRes!.isError).toBe(false);
      expect(JSON.stringify(obsRes!.content)).toContain("ZmFrZQ==");
    } finally {
      scope.dispose();
    }
  });

  it("routes commands to owning clientId across multiple UI clients and preserves Scope on same-grant re-sync", async () => {
    const dir = createTempDir("in-app-browser-multi-client-");
    const dbPath = join(dir, "store.db");
    const scope = Scope.createRoot();
    const ac = new AbortController();
    try {
      scope.provide(createDescriptor(SqliteService, { path: dbPath }));
      scope.provide(createDescriptor(SecretStorageService, { profileId: "e2e-multi", key: new Uint8Array(32).fill(9) }));
      scope.provide(createDescriptor(BrowserCookieService));
      scope.provide(createDescriptor(BrowserProxyConfigToken, { port: 0 }));
      scope.provide(createDescriptor(BrowserProxyService));
      scope.provide(createDescriptor(BrowserSessionManager));
      scope.provide(createDescriptor(BrowserUiBridgeService));
      await scope.ready();

      const uiBridge = scope.get(BrowserUiBridgeService);
      const seenA: string[] = [];
      const seenB: string[] = [];

      const streamA = uiBridge.connectCommandStream(ac.signal, "client-a");
      const streamB = uiBridge.connectCommandStream(ac.signal, "client-b");

      const pumpA = (async () => {
        for await (const cmd of streamA) {
          seenA.push(cmd.type);
          uiBridge.reportCommandResult({ commandId: cmd.commandId, ok: true, value: "from-a" });
        }
      })();
      const pumpB = (async () => {
        for await (const cmd of streamB) {
          seenB.push(cmd.type);
          uiBridge.reportCommandResult({ commandId: cmd.commandId, ok: false, error: { name: "Error", message: "wrong client" } });
        }
      })();

      const firstScope = uiBridge.registerSession({
        sessionId: "tab-a",
        agentGrant: "grant-1",
        clientId: "client-a",
        url: "https://a.test/",
        title: "A",
      });
      // Re-sync with same agentGrant (e.g. WS reconnect / HMR) must reuse the existing Scope.
      const resyncedScope = uiBridge.registerSession({
        sessionId: "tab-a",
        agentGrant: "grant-1",
        clientId: "client-a",
        url: "https://a.test/next",
        title: "A2",
      });
      expect(resyncedScope).toBe(firstScope);
      expect(firstScope.isDisposed).toBe(false);

      // Even though client-b connected after client-a, commands for tab-a must route to client-a.
      const res = await uiBridge.dispatchCommand({
        sessionId: "tab-a",
        type: "eval",
        payload: { code: "1+1" },
      });
      expect(res.ok).toBe(true);
      expect(res.value).toBe("from-a");
      expect(seenA).toEqual(["eval"]);
      expect(seenB).toEqual([]);

      uiBridge.registerSession({ sessionId: "tab-a", agentGrant: null, clientId: "client-a" });
      const resumed = uiBridge.registerSession({
        sessionId: "tab-a",
        agentGrant: "grant-2",
        clientId: "client-a",
        title: "Resumed",
      });
      await resumed.ready();
      uiBridge.updateSessionState({ sessionId: "tab-a", agentGrant: "grant-1", title: "Obsolete" });
      uiBridge.unregisterSession("tab-a", "client-b");
      expect(resumed.isDisposed).toBe(false);
      const session = resumed.get(BrowserSession);
      expect(session.title.value).toBe("Resumed");
      expect((await session.eval("1+2")).value).toBe("from-a");
      expect(seenB).toEqual([]);

      ac.abort();
      await Promise.all([pumpA, pumpB]);
    } finally {
      ac.abort();
      const sqlite = scope.get(SqliteService);
      scope.dispose();
      await sqlite.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("routes openTab to the workbench client viewing the owning chat rather than newer background or standalone clients", async () => {
    const dir = createTempDir("in-app-browser-open-tab-routing-");
    const dbPath = join(dir, "store.db");
    const scope = Scope.createRoot();
    const ac = new AbortController();
    try {
      scope.provide(createDescriptor(SqliteService, { path: dbPath }));
      scope.provide(
        createDescriptor(SecretStorageService, {
          profileId: "e2e-open-tab-routing",
          key: new Uint8Array(32).fill(11),
        }),
      );
      scope.provide(createDescriptor(BrowserCookieService));
      scope.provide(createDescriptor(BrowserProxyConfigToken, { port: 0 }));
      scope.provide(createDescriptor(BrowserProxyService));
      scope.provide(createDescriptor(BrowserSessionManager));
      scope.provide(createDescriptor(BrowserUiBridgeService));
      await scope.ready();

      const uiBridge = scope.get(BrowserUiBridgeService);
      const seenA: string[] = [];
      const seenB: string[] = [];
      const seenStandalone: string[] = [];

      const streamA = uiBridge.connectCommandStream(ac.signal, "client-a");
      const streamB = uiBridge.connectCommandStream(ac.signal, "client-b");
      const streamStandalone = uiBridge.connectCommandStream(ac.signal, "client-standalone");

      uiBridge.updateClientState({
        clientId: "client-a",
        canOpenTabs: true,
        activeOwnerId: "chat-target",
        visible: true,
        focused: false,
      });
      uiBridge.updateClientState({
        clientId: "client-b",
        canOpenTabs: true,
        activeOwnerId: "chat-other",
        visible: true,
        focused: true,
      });
      uiBridge.updateClientState({
        clientId: "client-standalone",
        canOpenTabs: false,
        activeOwnerId: null,
        visible: true,
        focused: true,
      });

      const pumpA = (async () => {
        for await (const cmd of streamA) {
          seenA.push(cmd.type);
          if (cmd.type === "openTab" && cmd.sessionId) {
            uiBridge.registerSession({
              sessionId: cmd.sessionId,
              agentGrant: "grant-target",
              clientId: "client-a",
            });
          }
          uiBridge.reportCommandResult({ commandId: cmd.commandId, ok: true });
        }
      })();
      const pumpB = (async () => {
        for await (const cmd of streamB) {
          seenB.push(cmd.type);
          uiBridge.reportCommandResult({ commandId: cmd.commandId, ok: true });
        }
      })();
      const pumpStandalone = (async () => {
        for await (const cmd of streamStandalone) {
          seenStandalone.push(cmd.type);
          uiBridge.reportCommandResult({
            commandId: cmd.commandId,
            ok: false,
            error: { name: "Error", message: "standalone cannot openTab" },
          });
        }
      })();

      const sessionScope = await uiBridge.ensureActiveSession("https://example.com", "chat-target");
      expect(sessionScope.isDisposed).toBe(false);
      expect(seenA).toEqual(["openTab"]);
      expect(seenB).toEqual([]);
      expect(seenStandalone).toEqual([]);

      ac.abort();
      await Promise.all([pumpA, pumpB, pumpStandalone]);
    } finally {
      ac.abort();
      const sqlite = scope.get(SqliteService);
      scope.dispose();
      await sqlite.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("opens standalone browser tab URL via host opener without an existing UI client and routes commands to it", async () => {
    const dir = createTempDir("in-app-browser-standalone-");
    const dbPath = join(dir, "store.db");
    const scope = Scope.createRoot();
    const ac = new AbortController();
    let pumpStandalone: Promise<void> | undefined;
    try {
      scope.provide(createDescriptor(SqliteService, { path: dbPath }));
      scope.provide(createDescriptor(SecretStorageService, { profileId: "e2e-standalone", key: new Uint8Array(32).fill(11) }));
      scope.provide(createDescriptor(BrowserCookieService));
      scope.provide(createDescriptor(BrowserProxyConfigToken, { port: 0, hostOrigin: "http://127.0.0.1:2233" }));
      scope.provide(createDescriptor(BrowserProxyService));
      scope.provide(createDescriptor(BrowserSessionManager));
      scope.provide(createDescriptor(BrowserUiBridgeService));
      await scope.ready();

      const uiBridge = scope.get(BrowserUiBridgeService);
      expect(uiBridge.hasConnectedClient).toBe(false);

      let launchedUrl = "";
      const sessionScope = await uiBridge.ensureActiveSession("https://example.com", "standalone-1", {
        token: "tok-123",
        standaloneOpener: async (url, sessionId) => {
          launchedUrl = url;
          const stream = uiBridge.connectCommandStream(ac.signal, "standalone-client");
          pumpStandalone = (async () => {
            for await (const cmd of stream) {
              uiBridge.reportCommandResult({
                commandId: cmd.commandId,
                ok: true,
                value: "from-standalone",
              });
            }
          })();
          uiBridge.registerSession({
            sessionId,
            agentGrant: "grant-standalone",
            clientId: "standalone-client",
            url: "https://example.com",
            title: "Example",
          });
        },
      });

      expect(launchedUrl).toBe(
        "http://127.0.0.1:2233/?mode=browser&sessionId=standalone-1&url=https%3A%2F%2Fexample.com&token=tok-123",
      );
      expect(sessionScope.isDisposed).toBe(false);

      const res = await uiBridge.dispatchCommand({
        sessionId: "standalone-1",
        type: "eval",
        payload: { code: "1+1" },
      });
      expect(res.ok).toBe(true);
      expect(res.value).toBe("from-standalone");

      ac.abort();
      await pumpStandalone;
    } finally {
      ac.abort();
      await pumpStandalone;
      const sqlite = scope.get(SqliteService);
      scope.dispose();
      await sqlite.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rewrites frame-ancestors CSP with loopback host origins", () => {
    const rewritten = rewriteCsp("default-src 'self'; frame-ancestors 'none'", {
      targetOrigin: "https://play2048.co",
      proxyPort: 55000,
      hostOrigin: "http://127.0.0.1:2233",
    });
    expect(rewritten).toContain("frame-ancestors http://127.0.0.1:2233 http://localhost:2233");
  });

  it("binds browser_navigate tabId deterministically to SessionStorageService.id", async () => {
    const dir = createTempDir("in-app-browser-session-bind-");
    const dbPath = join(dir, "store.db");
    const root = Scope.createRoot();
    try {
      root.provide(createDescriptor(SqliteService, { path: dbPath }));
      root.provide(SessionStorageHost);
      root.provide(BrowserSessionManager);
      await root.ready();

      const manager = root.get(BrowserSessionManager);
      const requestedIds: Array<string | undefined> = [];
      root.setup(() => {
        manager.useOpener(async (id) => {
          requestedIds.push(id);
          return manager.createSession(
            new (class extends BrowserSession {
              readonly id = id ?? "fallback";
              readonly url = ref("https://example.com");
              readonly title = ref("Example");
              readonly loading = ref(false);
              readonly dialogs = ref<readonly BrowserDialogEvent[]>([]);
        readonly pendingDialog = ref<BrowserDialogEvent | null>(null);
        readonly lastHttpStatus = ref<number | null>(null);
        async goBack(): Promise<void> {}
        async goForward(): Promise<void> {}
        async handleDialog(): Promise<BrowserDialogEvent | null> {
          return null;
        }
        async uploadFiles(): Promise<number> {
          return 0;
        }
        async getConsoleLogs() {
          return [];
        }
        consumeOpenedSessions(): readonly string[] {
          return [];
        }
              async navigate(targetUrl: string): Promise<void> {
                void targetUrl;
              }
              reload(): void {}
              async eval<T = unknown>(): Promise<EvalResult<T>> {
                return { ok: true };
              }
              async ensureModule(): Promise<void> {}
              async screenshot(): Promise<BrowserScreenshotResult> {
                return {
                  mimeType: "image/jpeg",
                  data: "",
                  width: 1,
                  height: 1,
                  url: this.url.value,
                  title: this.title.value,
                };
              }
            })(),
            { id },
          );
        });
      });

      const chatScope = root.createChild({ id: "chat-session" });
      chatScope.provide(ToolCallService);
      chatScope.provide(createDescriptor(SessionStorageService, { id: "sess-xyz" }));
      await chatScope.ready();
      chatScope.setup(() => useBrowserTools());

      const sessionId = chatScope.get(SessionStorageService).sessionId;
      expectTypeOf<Unbrand<typeof sessionId>>().toEqualTypeOf<string>();
      expectTypeOf(sessionId).not.toMatchTypeOf<ToolCallId>();
      const tools = chatScope.get(ToolCallService);
      for (const url of [
        "javascript:alert(1)",
        "file:///notes",
        "https://guest:demo@example.com/",
        "/relative/path",
      ]) {
        const [result] = await tools.execute([
          ToolCallBlock.create({
            id: brand<ToolCallId>(crypto.randomUUID()),
            name: "browser_navigate",
            arguments: JSON.stringify({ url }),
          }),
        ]);
        expect(result!.isError).toBe(true);
        expect(JSON.stringify(result!.content)).toMatch(/HTTP.*HTTPS/);
        expect(JSON.stringify(result!.content)).not.toContain("guest:demo");
        expect(requestedIds).toEqual([]);
      }
      const [navRes] = await tools.execute([
        ToolCallBlock.create({
          id: brand<ToolCallId>("tc-1"),
          name: "browser_navigate",
          arguments: JSON.stringify({ url: "https://example.com" }),
        }),
      ]);
      expect(navRes!.isError).toBe(false);

      expect(requestedIds).toEqual(["chat-sess-xyz"]);
      chatScope.dispose();
    } finally {
      const sqlite = root.get(SqliteService);
      root.dispose();
      await sqlite.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("aborts runaway synchronous loops via instrumentEvalTimeout without hanging", () => {
    expect(instrumentEvalTimeout("1 + 1", 500)).toBe("1 + 1");

    const guardedWhile = instrumentEvalTimeout("(() => { while (true) {} })()", 50);
    expect(() => (0, eval)(guardedWhile)).toThrow(/Browser eval timed out after 50ms/);

    const guardedSingleStmt = instrumentEvalTimeout("let i = 0; for (;;) i++;", 50);
    expect(() => (0, eval)(guardedSingleStmt)).toThrow(/Browser eval timed out after 50ms/);

    const guardedArrowRecursion = instrumentEvalTimeout(
      "const dfs = d => d === 0 ? 1 : dfs(d - 1) + dfs(d - 1); dfs(30);",
      50,
    );
    expect(() => (0, eval)(guardedArrowRecursion)).toThrow(/Browser eval timed out after 50ms/);

    const guardedStepLimit = instrumentEvalTimeout("for (let i = 0; i < 100; i++) {}", 5000, 10);
    expect(() => (0, eval)(guardedStepLimit)).toThrow(/Browser eval exceeded step budget/);

    const guardedStrictFn = instrumentEvalTimeout(
      'function f() { "use strict"; return typeof arguments; } f();',
      500,
    );
    expect((0, eval)(guardedStrictFn)).toBe("object");
  });
});
