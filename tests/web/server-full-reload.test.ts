import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
// Use the app's Vite copy for environment identity checks.
import { createServer, isRunnableDevEnvironment } from "../../apps/web/node_modules/vite-plus/dist/index.js";
import { createWebServer } from "../../apps/web/server.ts";
import * as serverModules from "../../apps/web/server-modules.ts";
import { afterAll, describe, expect, it, vi } from "vite-plus/test";

const webRoot = fileURLToPath(new URL("../../apps/web/", import.meta.url));
const tempDir = mkdtempSync(join(tmpdir(), "harness-web-reload-"));
process.env["HARNESS_DATA_DIR"] = tempDir;

afterAll(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

describe("web server full reload", { timeout: 30_000 }, () => {
  it("disposes the previous server scope instead of leaving it running beside the new one", async () => {
    const web = await createWebServer({
      root: webRoot,
      configFile: join(webRoot, "vite.config.ts"),
      logLevel: "silent",
      server: { watch: null, port: 0 },
    });
    const server = web.vite;
    try {
      await web.listen();
      const ssr = server.environments.ssr;
      if (!ssr || !isRunnableDevEnvironment(ssr)) throw new Error("ssr runner unavailable");
      type DevModule = typeof import("../../apps/web/src/server/dev.ts");
      type PresetModule = typeof import("../../packages/agent-preset/src/index.ts");
      const load = async () => {
        const dev = await ssr.runner.import("/src/server/dev.ts") as DevModule;
        await dev.getServerScope(web.database).ready();
        return dev;
      };
      const presetIds = async (dev: DevModule) => {
        const { AgentPresetRegistry } = (await ssr.runner.import(
          "@harness/agent-preset",
        )) as PresetModule;
        return [...dev.getServerScope(web.database).get(AgentPresetRegistry).presets.keys()];
      };

      const first = await load();
      const firstScope = first.getServerScope(web.database);
      expect(await presetIds(first)).toContain("pi-coding-agent");

      ssr.hot.send({ type: "full-reload" });
      await vi.waitFor(async () => expect(await load()).not.toBe(first));
      expect(firstScope.isDisposed).toBe(true);

      const next = await load();
      expect(next.getServerScope(web.database).isDisposed).toBe(false);
      expect(await presetIds(next)).toContain("pi-coding-agent");
    } finally {
      await web.close();
    }
  });

  it("keeps serving the same scope after an update invalidates the server entry", async () => {
    const web = await createWebServer({
      root: webRoot,
      configFile: join(webRoot, "vite.config.ts"),
      logLevel: "silent",
      server: { watch: null, port: 0 },
    });
    const server = web.vite;
    try {
      await web.listen();
      const ssr = server.environments.ssr;
      if (!ssr || !isRunnableDevEnvironment(ssr)) throw new Error("ssr runner unavailable");
      type DevModule = typeof import("../../apps/web/src/server/dev.ts");
      const load = serverModules.createServerModuleLoader(server);
      const first = await load<DevModule>("/src/server/dev.ts");
      first.getServerScope(web.database);

      // What Vite does to the importers of a hot-updated module, which the runner has applied.
      const entry = await ssr.moduleGraph.getModuleByUrl("/src/server/dev.ts");
      ssr.moduleGraph.invalidateModule(entry!);

      const next = await load<DevModule>("/src/server/dev.ts");
      expect(next.getServerScope(web.database)).toBe(first.getServerScope(web.database));
      expect(first.getServerScope(web.database).isDisposed).toBe(false);
    } finally {
      await web.close();
    }
  });

  it("rejects every load of a server module whose evaluation threw instead of serving its partial exports", async () => {
    const root = mkdtempSync(join(tempDir, "throwing-"));
    writeFileSync(
      join(root, "broken.ts"),
      'export const before = 1;\nthrow new Error("broken module evaluation");\nexport const after = 2;\n',
    );
    const server = await createServer({
      root,
      configFile: false,
      logLevel: "silent",
      server: { watch: null, middlewareMode: true, hmr: false },
    });
    try {
      const load = serverModules.createServerModuleLoader(server);
      await expect(load("/broken.ts")).rejects.toThrow("broken module evaluation");
      await expect(load("/broken.ts")).rejects.toThrow("broken module evaluation");
    } finally {
      await server.close();
    }
  });

  it("loads only /src/server/dev.ts through the SSR module loader across full reload", async () => {
    const loadedUrls: string[] = [];
    const origCreateLoader = serverModules.createServerModuleLoader;
    const loaderSpy = vi
      .spyOn(serverModules, "createServerModuleLoader")
      .mockImplementation((vite) => {
        const load = origCreateLoader(vite);
        return <T>(url: string) => {
          loadedUrls.push(url);
          return load<T>(url);
        };
      });
    const token = "full-reload-single-entry-token";
    vi.stubEnv("HARNESS_TOKEN", token);
    const web = await createWebServer({
      root: webRoot,
      configFile: join(webRoot, "vite.config.ts"),
      logLevel: "silent",
      server: { watch: null, port: 0 },
    });
    try {
      await web.listen();
      const ssr = web.vite.environments.ssr;
      if (!ssr || !isRunnableDevEnvironment(ssr)) throw new Error("ssr runner unavailable");
      const origin = new URL(web.loginUrl.value!).origin;
      const login = await fetch(`${origin}/api/auth/login`, {
        method: "POST",
        headers: { Origin: origin, "content-type": "application/json" },
        body: JSON.stringify({ password: token }),
      });
      expect(login.status).toBe(200);
      const cookie = login.headers.get("set-cookie")!.split(";")[0]!;

      const fetchPinnedCsp = async () => {
        const page = await fetch(`${origin}/`, { headers: { Cookie: cookie, Origin: origin } });
        expect(page.status).toBe(200);
        const csp = page.headers.get("content-security-policy");
        expect(csp).toMatch(/frame-src 'self' http:\/\/\*\.s-[\da-f]+\.proxy\.localhost:\d+/);
        return csp;
      };

      const firstCsp = await vi.waitFor(fetchPinnedCsp, { timeout: 20_000 });

      const firstDev = await serverModules.getLoadedServerModule<
        typeof import("../../apps/web/src/server/dev.ts")
      >(web.vite, "/src/server/dev.ts");
      expect(firstDev).toBeDefined();
      const firstScope = firstDev!.getServerScope(web.database);
      expect(firstScope.isDisposed).toBe(false);

      ssr.hot.send({ type: "full-reload" });
      await vi.waitFor(() => {
        expect(firstScope.isDisposed).toBe(true);
      });

      const reloadedCsp = await vi.waitFor(fetchPinnedCsp, { timeout: 20_000 });

      const nextDev = await serverModules.getLoadedServerModule<
        typeof import("../../apps/web/src/server/dev.ts")
      >(web.vite, "/src/server/dev.ts");
      expect(nextDev).toBeDefined();
      expect(nextDev).not.toBe(firstDev);
      expect(reloadedCsp).not.toBe(firstCsp);
      expect(loadedUrls.length).toBeGreaterThan(0);
      expect(new Set(loadedUrls)).toEqual(new Set(["/src/server/dev.ts"]));
    } finally {
      loaderSpy.mockRestore();
      vi.unstubAllEnvs();
      await web.close();
    }
  });
});
