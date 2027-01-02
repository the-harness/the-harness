import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it, vi } from "vite-plus/test";
import { createWebServer } from "../../apps/web/server.ts";
import * as serverModules from "../../apps/web/server-modules.ts";
import { openTestGateway } from "../../apps/web/tests/gateway-client.ts";

type DevModule = typeof import("../../apps/web/src/server/dev.ts");

const webRoot = fileURLToPath(new URL("../../apps/web/", import.meta.url));
const tempDir = mkdtempSync(join(tmpdir(), "harness-web-recovery-"));
process.env["HARNESS_DATA_DIR"] = tempDir;

afterAll(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

async function withPatchedDevModule(
  token: string,
  patch: (raw: DevModule) => Partial<DevModule>,
  run: (ctx: { gateway: Awaited<ReturnType<typeof openTestGateway>>; scopes: ReturnType<DevModule["getServerScope"]>[] }) => Promise<void>,
): Promise<void> {
  vi.stubEnv("HARNESS_TOKEN", token);
  const scopes: ReturnType<DevModule["getServerScope"]>[] = [];
  const origCreateLoader = serverModules.createServerModuleLoader;
  const loaderSpy = vi
    .spyOn(serverModules, "createServerModuleLoader")
    .mockImplementation((vite) => {
      const load = origCreateLoader(vite);
      return async <T>(url: string) => {
        const mod = await load<T>(url);
        if (url !== "/src/server/dev.ts") return mod;
        const raw = mod as unknown as DevModule;
        const patched = patch(raw);
        return {
          ...raw,
          ...patched,
          getServerScope(database: Parameters<DevModule["getServerScope"]>[0], origin?: string) {
            const scope = (patched.getServerScope ?? raw.getServerScope)(database, origin);
            if (!scopes.includes(scope)) scopes.push(scope);
            return scope;
          },
        } as unknown as T;
      };
    });

  const web = await createWebServer({
    root: webRoot,
    configFile: join(webRoot, "vite.config.ts"),
    logLevel: "silent",
    server: { watch: null, port: 0 },
  });
  try {
    await web.listen();
    const origin = new URL(web.loginUrl.value!).origin;
    const gateway = await openTestGateway(origin, { Authorization: `Bearer ${token}` });
    try {
      await run({ gateway, scopes });
    } finally {
      gateway.close();
    }
  } finally {
    loaderSpy.mockRestore();
    vi.unstubAllEnvs();
    await web.close();
  }
}

describe("web server scope recovery", { timeout: 30_000 }, () => {
  it("disposes and replaces the cached scope after scope.ready() rejects once", async () => {
    let failOnce = true;
    await withPatchedDevModule(
      "scope-recovery-ready-token",
      (raw) => ({
        getServerScope(database, origin) {
          const scope = raw.getServerScope(database, origin);
          if (failOnce) {
            failOnce = false;
            const origReady = scope.ready.bind(scope);
            scope.ready = async () => {
              throw new Error("Context is not initialized yet.");
            };
            scope.onDispose(() => {
              scope.ready = origReady;
            });
          }
          return scope;
        },
      }),
      async ({ gateway, scopes }) => {
        await expect(gateway.call("terminal.list")).rejects.toThrow("Context is not initialized yet.");
        expect(scopes).toHaveLength(1);
        expect(scopes[0]!.isDisposed).toBe(true);

        await expect(gateway.call("terminal.list")).resolves.toEqual([]);
        expect(scopes).toHaveLength(2);
        expect(scopes[1]!.isDisposed).toBe(false);
        expect(scopes[1]).not.toBe(scopes[0]);
      },
    );
  });

  it("disposes and replaces the cached scope after setupServerGateway() rejects once", async () => {
    let failOnce = true;
    await withPatchedDevModule(
      "scope-recovery-gateway-token",
      (raw) => ({
        async setupServerGateway(...args) {
          if (failOnce) {
            failOnce = false;
            throw new Error("gateway setup boom");
          }
          return raw.setupServerGateway(...args);
        },
      }),
      async ({ gateway, scopes }) => {
        await expect(gateway.call("terminal.list")).rejects.toThrow("gateway setup boom");
        expect(scopes).toHaveLength(1);
        expect(scopes[0]!.isDisposed).toBe(true);

        await expect(gateway.call("terminal.list")).resolves.toEqual([]);
        expect(scopes).toHaveLength(2);
        expect(scopes[1]!.isDisposed).toBe(false);
      },
    );
  });
});
