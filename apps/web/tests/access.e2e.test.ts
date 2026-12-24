import { once } from "node:events";
import { createServer as createHttpServer, request, Server } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { AccessTokenService } from "@harness/access-token";
import { createDescriptor, Scope } from "@harness/di";
import { SqliteService } from "@harness/sqlite";
import { HttpAccessControlService, resolveHttpAccessOptions } from "@harness/http-access-control";
import type { ViteDevServer } from "vite-plus";
import { createWebServer, type WebServer } from "../server.ts";
import * as serverModules from "../server-modules.ts";
import { afterAll, beforeAll, expect, it, vi } from "vite-plus/test";
import { WebSocket } from "ws";
import { shallowRef } from "reactivity";

let web: WebServer;
let vite: ViteDevServer;
const moduleWork: string[] = [];
let runtimeLoads = 0;
let listeningServers: unknown[];
let origin: string;
const password = "web-access-regression-password";
const token = "web-access-regression-token";

beforeAll(async () => {
  vi.stubEnv("HARNESS_DATA_DIR", ":memory:");
  vi.stubEnv("HARNESS_PASSWORD", password);
  vi.stubEnv("HARNESS_TOKEN", token);
  vi.stubEnv("HARNESS_ORIGIN", "https://harness.example.test");
  const listen = vi.spyOn(Server.prototype, "listen");
  const createLoader = serverModules.createServerModuleLoader;
  const loader = vi.spyOn(serverModules, "createServerModuleLoader").mockImplementation((vite) => {
    const load = createLoader(vite);
    return <T>(url: string) => {
      if (url === "/src/server/dev.ts") runtimeLoads++;
      return load<T>(url);
    };
  });
  try {
    web = await createWebServer({
      root: fileURLToPath(new URL("../", import.meta.url)),
      server: { host: "127.0.0.1", port: 0, watch: null, preTransformRequests: false },
      optimizeDeps: { noDiscovery: true, include: [] },
      plugins: [{
        name: "test:observe-module-work",
        enforce: "pre",
        config(config) {
          // Measure only request-driven work, excluding the application's automatic client warmup.
          if (config.server?.warmup) config.server.warmup.clientFiles = [];
        },
        applyToEnvironment: (environment) => environment.name === "client",
        resolveId(id) {
          moduleWork.push(`resolve:${id}`);
          if (id === "\0harness-access-probe") return id;
        },
        load(id) {
          moduleWork.push(`load:${id}`);
          if (id === "\0harness-access-probe") return "export const value = 1; import.meta.hot.accept();";
        },
        transform(_code, id) { moduleWork.push(`transform:${id}`); },
      }],
    });
    vite = web.vite;
    await web.listen();
    expect(runtimeLoads).toBeGreaterThan(0);
    origin = `http://127.0.0.1:${(web.httpServer.address() as AddressInfo).port}`;
    listeningServers = [...listen.mock.contexts];
  } finally {
    loader.mockRestore();
    listen.mockRestore();
  }
}, 30_000);

afterAll(async () => {
  await web?.close();
  vi.unstubAllEnvs();
});

function rejectedUpgrade(path: string, headers: Record<string, string> = {}, protocol?: string): Promise<number | undefined> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`${origin.replace("http:", "ws:")}${path}`, protocol ?? [], { headers });
    socket.on("error", reject);
    socket.on("unexpected-response", (_request, response) => {
      response.resume();
      socket.terminate();
      resolve(response.statusCode);
    });
    socket.on("open", () => {
      socket.terminate();
      reject(new Error("Unauthorized WebSocket accepted"));
    });
  });
}

it("serves the anonymous login page without admitting requests to Vite or its HMR socket", async () => {
  const initialRuntimeLoads = runtimeLoads;
  expect(listeningServers).toEqual([web.httpServer]);
  expect(vite.httpServer).toBeNull();
  const ws = vite.config.server.ws;
  expect(ws && ws.server?.listening).toBe(false);
  const before = [...moduleWork];
  const login = await fetch(origin);
  const html = await login.text();
  expect(html).toContain("Sign in to Harness");
  expect(html).not.toContain("/@vite/client");
  expect(html).not.toContain('src="');
  for (const path of [
    "/@vite/client",
    "/src/main.ts",
    "/src/server/dev.ts?raw",
    "/@fs/etc/passwd?raw",
    "/@id/__x00__harness-access-probe",
    "/src/main.ts.map",
    "/__open-in-editor?file=/tmp/private",
  ]) {
    expect((await fetch(`${origin}${path}`)).status).toBe(401);
  }
  expect((await fetch(origin, { headers: { Accept: "text/x-vite-ping" } })).status).toBe(200);
  const resource = "/api/vscode-webview-resource/" + "a".repeat(32) + "/00000000-0000-0000-0000-000000000000/file/private";
  expect((await fetch(`${origin}${resource}`)).status).toBe(404);
  for (const protocol of ["vite-hmr", "vite-ping"]) {
    expect(await rejectedUpgrade(`/__hmr?token=${vite.config.webSocketToken}`, {}, protocol)).toBe(401);
    expect(await rejectedUpgrade(`/__hmr?token=${vite.config.webSocketToken}`, { Origin: origin }, protocol)).toBe(401);
  }
  expect(vite.ws.clients.size).toBe(0);
  expect(moduleWork).toEqual(before);
  expect(runtimeLoads).toBe(initialRuntimeLoads);
}, 30_000);

it("keeps authentication ahead of Vite across restart and admits the authenticated client HMR channel", async () => {
  const login = await fetch(`${origin}/api/auth/login`, {
    method: "POST",
    headers: { Origin: origin, "content-type": "application/json" },
    body: JSON.stringify({ password }),
  });
  const cookie = login.headers.get("set-cookie")!.split(";")[0]!;
  for (const restart of [false, true]) {
    if (restart) {
      const restarting = vite.restart();
      expect((await fetch(`${origin}/@id/__x00__harness-access-probe`)).status).toBe(401);
      expect(await rejectedUpgrade(`/__hmr?token=${vite.config.webSocketToken}`, {}, "vite-hmr")).toBe(401);
      await restarting;
    }
    const before = [...moduleWork];
    expect((await fetch(`${origin}/@id/__x00__harness-access-probe`)).status).toBe(401);
    expect(await rejectedUpgrade(`/__hmr?token=${vite.config.webSocketToken}`, {}, "vite-hmr")).toBe(401);
    for (const site of [undefined, "same-site", "cross-site"]) {
      const headers: Record<string, string> = { Cookie: cookie };
      if (site) headers["Sec-Fetch-Site"] = site;
      expect((await fetch(`${origin}/@id/__x00__harness-access-probe`, { headers })).status).toBe(403);
    }
    expect(moduleWork).toEqual(before);
    const module = await fetch(`${origin}/@id/__x00__harness-access-probe`, { headers: { Cookie: cookie, Origin: origin } });
    expect(module.status).toBe(200);
    expect(await module.text()).toContain("createHotContext");
    expect(moduleWork.length).toBeGreaterThan(before.length);
    const client = await fetch(`${origin}/@vite/client`, { headers: { Cookie: cookie, Origin: origin } });
    expect(client.status).toBe(200);
    expect(await client.text()).toContain("/__hmr");
    let ssrMessages = 0;
    const onSsrMessage = () => { ssrMessages++; };
    vite.environments.ssr.hot.on("test:admission", onSsrMessage);
    vite.ws.on("test:admission", (_data, client) => client.send("test:admitted", { ok: true }));
    const socket = new WebSocket(`${origin.replace("http:", "ws:")}/__hmr?token=${vite.config.webSocketToken}`, "vite-hmr", {
      headers: { Origin: origin, Cookie: cookie },
    });
    try {
      await once(socket, "open");
      const reply = new Promise<unknown>((resolve) => socket.on("message", (data) => {
        const message = JSON.parse(String(data));
        if (message.type === "custom") resolve(message);
      }));
      socket.send(JSON.stringify({ type: "custom", event: "test:admission", data: {} }));
      expect(await reply).toEqual({ type: "custom", event: "test:admitted", data: { ok: true } });
      expect(ssrMessages).toBe(0);
    } finally {
      socket.terminate();
      vite.environments.ssr.hot.off("test:admission", onSsrMessage);
    }
    for (const hostile of ["https://attacker.example", "null", "http://127.0.0.1:1"]) {
      expect(await rejectedUpgrade(`/__hmr?token=${vite.config.webSocketToken}`, {
        Origin: hostile, Cookie: cookie,
      }, "vite-hmr")).toBe(401);
    }
  }
});

it("rejects anonymous terminal, resource and RPC access on the actual Vite app entry", async () => {
  const initialRuntimeLoads = runtimeLoads;
  const status = await fetch(`${origin}/api/auth/status`);
  expect(await status.json()).toEqual({ authRequired: true, authenticated: false });
  expect(
    (await fetch(`${origin}/api/vscode-webview-resource/unknown/panel/file/private`)).status,
  ).toBe(404);
  expect(await rejectedUpgrade("/api/transport/ws")).toBe(401);
  expect(await rejectedUpgrade("/api/transport/ws", {
    "X-Forwarded-For": "127.0.0.1",
    "X-Forwarded-Host": new URL(origin).host,
  })).toBe(401);
  expect(runtimeLoads).toBe(initialRuntimeLoads);
});

it.each(["/API/transport/ws", "/api/transport/../..", "/api/transport/../../api/auth/status"])(
  "authenticates the original API route before handling %s",
  async (path) => {
    const initialRuntimeLoads = runtimeLoads;
    const status = await new Promise<number | undefined>((resolve, reject) => {
      const req = request(origin, {
        path,
        method: "POST",
        headers: { Origin: origin, "content-type": "application/json" },
      }, (response) => {
        response.resume();
        resolve(response.statusCode);
      });
      req.on("error", reject);
      req.end(JSON.stringify({ shell: "must-not-be-spawned" }));
    });
    expect(status).toBe(401);
    expect(runtimeLoads).toBe(initialRuntimeLoads);
  },
);

it("allows password login and cookie-authenticated RPC while rejecting hostile browser origins", async () => {
  const login = await fetch(`${origin}/api/auth/login`, {
    method: "POST",
    headers: { Origin: origin, "content-type": "application/json" },
    body: JSON.stringify({ password }),
  });
  expect(login.status).toBe(200);
  const cookie = login.headers.get("set-cookie")!.split(";")[0]!;
  const status = await fetch(`${origin}/api/auth/status`, { headers: { Cookie: cookie, Origin: origin } });
  expect(await status.json()).toEqual({ authRequired: true, authenticated: true });
  const socket = new WebSocket(`${origin.replace("http:", "ws:")}/api/transport/ws`, {
    headers: { Origin: origin, Cookie: cookie },
  });
  try {
    await once(socket, "open");
    const ready = once(socket, "message");
    socket.send(JSON.stringify({ type: "hello", id: "login" }));
    const [data] = await ready;
    const readyFrame = JSON.parse(String(data));
    expect(readyFrame).toMatchObject({ type: "ready" });
    expect(readyFrame.authority.principal.$variants.at(-1)).toBe("core:access:principal:owner");
  } finally {
    socket.terminate();
  }
  for (const hostile of ["https://attacker.example", "null", "http://127.0.0.1:1"]) {
    expect((await fetch(`${origin}/api/transport/ws`, {
      method: "POST",
      headers: { Origin: hostile, Cookie: cookie },
      body: "{}",
    })).status).toBe(403);
    expect(await rejectedUpgrade("/api/transport/ws", { Origin: hostile, Cookie: cookie })).toBe(401);
  }
});

it("requires configured credentials behind a loopback proxy and ignores forged forwarding headers", async () => {
  expect(await rejectedUpgrade("/api/transport/ws", {
    Host: "harness.example.test",
    Origin: "https://harness.example.test",
  })).toBe(401);
  expect(await rejectedUpgrade("/api/transport/ws", {
    Host: "attacker.example",
    Origin: origin,
    Authorization: `Bearer ${token}`,
    "X-Forwarded-Host": new URL(origin).host,
  })).toBe(401);
  const socket = new WebSocket(`${origin.replace("http:", "ws:")}/api/transport/ws`, {
    headers: {
      Host: "harness.example.test",
      Origin: "https://harness.example.test",
      Authorization: `Bearer ${token}`,
    },
  });
  try {
    await once(socket, "open");
    const ready = once(socket, "message");
    socket.send(JSON.stringify({ type: "hello", id: "proxy" }));
    const [data] = await ready;
    const readyFrame = JSON.parse(String(data));
    expect(readyFrame).toMatchObject({ type: "ready" });
    expect(readyFrame.authority.principal.$variants.at(-1)).toBe("core:access:principal:owner");
  } finally {
    socket.terminate();
  }
});

it("generates a login password when no credentials are configured", async () => {
  const origins = shallowRef<readonly string[]>([]);
  const scope = Scope.createRoot();
  scope.provide(createDescriptor(SqliteService, { path: ":memory:" }));
  scope.provide(AccessTokenService);
  scope.provide(createDescriptor(HttpAccessControlService, resolveHttpAccessOptions({ origins })));
  const access = scope.get(HttpAccessControlService);
  await access.initialize();
  const generated = scope.get(AccessTokenService).token;
  expect(generated).toMatch(/^[\w-]{43}$/);
  const server = createHttpServer(async (request, response) => {
    if (!(await access.handleRequest(request, response))) response.end("protected");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const localOrigin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  origins.value = [localOrigin];
  try {
    expect((await fetch(`${localOrigin}/api/private`)).status).toBe(401);
    const login = await fetch(`${localOrigin}/api/auth/login`, {
      method: "POST",
      headers: { Origin: localOrigin, "content-type": "application/json" },
      body: JSON.stringify({ password: generated }),
    });
    expect(login.status).toBe(200);
    const response = await fetch(`${localOrigin}/api/private`, {
      headers: { Cookie: login.headers.get("set-cookie")!.split(";")[0]!, Origin: localOrigin },
    });
    expect(await response.text()).toBe("protected");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    scope.dispose();
  }
});
