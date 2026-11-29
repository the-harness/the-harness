import { once } from "node:events";
import { createServer as createHttpServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { createDescriptor, createRootScope } from "@harness/di";
import { HttpAccessControlService } from "@harness/http-access-control";
import { createServer, type ViteDevServer } from "vite-plus";
import { afterAll, beforeAll, expect, it, vi } from "vite-plus/test";
import { WebSocket } from "ws";
import { shallowRef } from "reactivity";
import { resolveWebAccessOptions } from "../src/server/access.ts";

let vite: ViteDevServer;
let origin: string;
const password = "web-access-regression-password";
const token = "web-access-regression-token";

beforeAll(async () => {
  vi.stubEnv("HARNESS_PASSWORD", password);
  vi.stubEnv("HARNESS_TOKEN", token);
  vi.stubEnv("HARNESS_ORIGIN", "https://harness.example.test");
  vite = await createServer({
    root: fileURLToPath(new URL("../", import.meta.url)),
    server: { host: "127.0.0.1", port: 0, strictPort: false, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  await vite.listen();
  origin = `http://127.0.0.1:${(vite.httpServer!.address() as AddressInfo).port}`;
}, 30_000);

afterAll(async () => {
  await vite?.close();
  vi.unstubAllEnvs();
});

function rejectedUpgrade(path: string, headers: Record<string, string> = {}): Promise<number | undefined> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`${origin.replace("http:", "ws:")}${path}`, { headers });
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

it("rejects anonymous terminal, resource and RPC access on the actual Vite app entry", async () => {
  const status = await fetch(`${origin}/api/auth/status`);
  expect(await status.json()).toEqual({ authRequired: true, authenticated: false });
  expect((await fetch(`${origin}/api/terminals`)).status).toBe(401);
  expect(
    (await fetch(`${origin}/api/vscode-webview-resource/unknown/panel/file/private`)).status,
  ).toBe(404);
  const create = await fetch(`${origin}/api/terminals`, {
    method: "POST",
    headers: { Origin: origin, "content-type": "application/json" },
    body: JSON.stringify({ shell: "must-not-be-spawned", args: ["private"] }),
  });
  expect(create.status).toBe(401);
  expect(await rejectedUpgrade("/api/transport/ws")).toBe(401);
  expect(await rejectedUpgrade("/ws/terminals/private")).toBe(401);
  expect(await rejectedUpgrade("/api/transport/ws", {
    "X-Forwarded-For": "127.0.0.1",
    "X-Forwarded-Host": new URL(origin).host,
  })).toBe(401);
  expect(vite.environments.ssr.moduleGraph.urlToModuleMap.has("/src/server/dev.ts")).toBe(false);
});

it.each(["/API/terminals", "/api/terminals/../..", "/api/terminals/../../api/auth/status"])(
  "authenticates the original API route before handling %s",
  async (path) => {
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
    expect(vite.environments.ssr.moduleGraph.urlToModuleMap.has("/src/server/dev.ts")).toBe(false);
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
  const status = await fetch(`${origin}/api/auth/status`, { headers: { Cookie: cookie } });
  expect(await status.json()).toEqual({ authRequired: true, authenticated: true });
  const socket = new WebSocket(`${origin.replace("http:", "ws:")}/api/transport/ws`, {
    headers: { Origin: origin, Cookie: cookie },
  });
  try {
    await once(socket, "open");
    const ready = once(socket, "message");
    socket.send(JSON.stringify({ type: "hello", id: "login" }));
    const [data] = await ready;
    expect(JSON.parse(String(data))).toMatchObject({ type: "ready", role: "owner" });
  } finally {
    socket.terminate();
  }
  for (const hostile of ["https://attacker.example", "null", "http://127.0.0.1:1"]) {
    expect((await fetch(`${origin}/api/terminals`, {
      method: "POST",
      headers: { Origin: hostile, Cookie: cookie },
      body: "{}",
    })).status).toBe(403);
    expect(await rejectedUpgrade("/api/transport/ws", { Origin: hostile, Cookie: cookie })).toBe(401);
    expect(await rejectedUpgrade("/ws/terminals/private", { Origin: hostile, Cookie: cookie })).toBe(401);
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
    expect(JSON.parse(String(data))).toMatchObject({ type: "ready", role: "owner" });
  } finally {
    socket.terminate();
  }
});

it("generates a login password when no credentials are configured", async () => {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const origins = shallowRef<readonly string[]>([]);
  const scope = createRootScope();
  scope.provide(createDescriptor(HttpAccessControlService, resolveWebAccessOptions({ origins })));
  const access = scope.get(HttpAccessControlService);
  const generated = String(log.mock.calls[0]?.[0]).replace("Harness login password: ", "");
  log.mockRestore();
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
      headers: { Cookie: login.headers.get("set-cookie")!.split(";")[0]! },
    });
    expect(await response.text()).toBe("protected");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    scope.dispose();
  }
});
