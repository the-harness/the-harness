import { once } from "node:events";
import { createServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, expect, it, vi } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";

type Gateway = typeof import("../../packages/gateway/src/web.ts");
let modules: Awaited<ReturnType<typeof createHarnessModules>>;
let gateway: Gateway;

beforeAll(async () => {
  modules = await createHarnessModules();
  gateway = await modules.load<Gateway>("/packages/gateway/src/web.ts");
});
afterAll(async () => modules.close());

it.each(["missing", "empty", "rejected", "throws"])(
  "rejects %s authentication before resolving a runtime, including loopback proxy requests",
  async (mode) => {
    const resolveRuntime = vi.fn();
    const server = createServer();
    gateway.attachGateway(server, resolveRuntime, {
      authenticators:
        mode === "missing"
          ? undefined
          : mode === "empty"
            ? []
            : [{
                authenticate() {
                  if (mode === "throws") throw new Error("authentication unavailable");
                  return null;
                },
              }],
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const status = await new Promise<number | undefined>((resolve, reject) => {
        const req = request({
          host: "127.0.0.1",
          port: (server.address() as AddressInfo).port,
          path: "/api/transport/ws",
          headers: {
            Connection: "Upgrade",
            Upgrade: "websocket",
            "Sec-WebSocket-Version": "13",
            "Sec-WebSocket-Key": "YWJjZGVmZ2hpamtsbW5vcA==",
            "X-Forwarded-For": "127.0.0.1",
            "X-Forwarded-Host": "localhost",
          },
        }, (res) => {
          res.resume();
          resolve(res.statusCode);
        });
        req.on("upgrade", (_res, socket) => {
          socket.destroy();
          reject(new Error("Unauthenticated upgrade accepted"));
        });
        req.on("error", reject);
        req.end();
      });
      expect(status).toBe(401);
      expect(resolveRuntime).not.toHaveBeenCalled();
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  },
);

it("keeps the authenticated identity when a client claims owner in hello", async () => {
  const access = await modules.load<typeof import("../../packages/access/src/index.ts")>(
    "/packages/access/src/index.ts",
  );
  const server = createServer();
  gateway.attachGateway(server, vi.fn<(harnessId?: string) => Promise<never>>(), {
    authenticators: [
      gateway.createTokenAuthenticator({
        tokens: [
          {
            token: "observer-credential",
            surfaceId: "verified",
            authority: access.AccessAuthority.none(),
          },
        ],
      }),
    ],
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const socket = new WebSocket(
    `ws://127.0.0.1:${(server.address() as AddressInfo).port}/api/transport/ws?token=observer-credential`,
  );
  try {
    await once(socket, "open");
    const ready = once(socket, "message");
    socket.send(JSON.stringify({ type: "hello", id: "hello", surfaceId: "forged", role: "owner" }));
    const [event] = (await ready) as [MessageEvent];
    const frame = JSON.parse(String(event.data));
    expect(frame).toMatchObject({ surfaceId: "verified" });
    const authority = access.AccessAuthority.deserialize(frame.authority);
    expect(authority.principal).toBeInstanceOf(access.AnonymousAccessPrincipal);
    expect(authority.grants).toEqual([]);
    const closed = once(socket, "close");
    socket.close();
    await closed;
  } finally {
    socket.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
