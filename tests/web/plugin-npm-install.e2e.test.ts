import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it, vi } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";
import { serverCalls } from "../helpers/server-calls.ts";

it("installs and activates an npm plugin without resolving the host workspace dependencies", async () => {
  const artifacts = join(process.cwd(), "temp", "artifacts");
  await mkdir(artifacts, { recursive: true });
  const directory = await mkdtemp(join(artifacts, "plugin-npm-"));
  const fixture = join(directory, "fixture");
  const cache = join(directory, "cache");
  const manifest = {
    name: "harness-install-fixture",
    version: "1.0.0",
    type: "module",
    main: "./unused.cjs",
    exports: {
      ".": {
        import: "./index.js",
        require: "./unused.cjs",
      },
    },
  };
  let baseUrl: string;
  let tarball: Buffer;
  const registry = createServer((request, response) => {
    if (request.url === `/${manifest.name}`) {
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({
        name: manifest.name,
        "dist-tags": { latest: manifest.version },
        versions: { [manifest.version]: { ...manifest, dist: { tarball: `${baseUrl}/plugin.tgz` } } },
      }));
    } else if (request.url === "/plugin.tgz") {
      response.end(tarball);
    } else {
      response.writeHead(404).end();
    }
  });
  const modules = await createHarnessModules();
  try {
    await mkdir(fixture);
    await writeFile(join(directory, "package.json"), JSON.stringify({
      private: true,
      dependencies: { "workspace-only": "catalog:" },
    }));
    await writeFile(join(fixture, "package.json"), JSON.stringify(manifest));
    const lifecycleLog = join(directory, "lifecycle.log");
    await writeFile(join(fixture, "index.js"), `
      import { appendFileSync } from "node:fs";
      import { CurrentScope, inject } from "@harness/di";
      import { RpcServerService } from "@harness/rpc";
      import { onScopeDispose } from "reactivity";
      const log = ${JSON.stringify(lifecycleLog)};
      export function setup() {
        inject(RpcServerService);
        appendFileSync(log, "setup:" + inject(CurrentScope).id + "\\n");
        onScopeDispose(() => appendFileSync(log, "dispose\\n"));
      }
    `);
    await promisify(execFile)("npm", ["pack", "--ignore-scripts", "--pack-destination", directory], { cwd: fixture });
    tarball = await readFile(join(directory, `${manifest.name}-${manifest.version}.tgz`));
    await new Promise<void>((resolve) => registry.listen(0, "127.0.0.1", resolve));
    const address = registry.address();
    if (!address || typeof address === "string") throw new Error("Fixture registry failed to listen");
    baseUrl = `http://127.0.0.1:${address.port}`;
    vi.stubEnv("npm_config_registry", baseUrl);
    vi.stubEnv("npm_config_cache", cache);

    const [di, sqlite, plugins, npm, runtime, rpc, stream, stateSync, transport, contract, npmContract] = await Promise.all([
      modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
      modules.load<typeof import("../../packages/sqlite/src/index.ts")>("/packages/sqlite/src/index.ts"),
      modules.load<typeof import("../../packages/plugins/src/index.ts")>("/packages/plugins/src/index.ts"),
      modules.load<typeof import("../../packages/plugins-npm/src/index.ts")>("/packages/plugins-npm/src/index.ts"),
      modules.load<typeof import("../../apps/web/src/server/plugin-loader.ts")>("/apps/web/src/server/plugin-loader.ts"),
      modules.load<typeof import("../../packages/rpc/src/index.ts")>("/packages/rpc/src/index.ts"),
      modules.load<typeof import("../../packages/stream/src/index.ts")>("/packages/stream/src/index.ts"),
      modules.load<typeof import("../../packages/state-sync/src/index.ts")>("/packages/state-sync/src/index.ts"),
      modules.load<typeof import("../../packages/transport/src/index.ts")>("/packages/transport/src/index.ts"),
      modules.load<typeof import("../../packages/plugins/src/types.ts")>("/packages/plugins/src/types.ts"),
      modules.load<typeof import("../../packages/plugins-npm/src/types.ts")>("/packages/plugins-npm/src/types.ts"),
    ]);
    const root = di.createRootScope();
    const loader = runtime.createPluginLoader();
    root.provideAll([
      di.createDescriptor(sqlite.SqliteService, { path: ":memory:" }),
      [transport.ServerTransport, transport.RootServerTransport],
    ]);
    const database = root.get(sqlite.SqliteService);
    try {
      const server = root.get(transport.ServerTransport) as InstanceType<typeof transport.RootServerTransport>;
      const id = contract.pluginsScope;
      const scope = root.createChild({ id });
      scope.provideAll([
        [transport.ServerTransport, server.childScope(id)],
        rpc.RpcServerService,
        stream.StreamServerService,
        stateSync.StateSyncServerService,
        di.createDescriptor(plugins.PluginService, { load: loader.load }),
      ]);
      scope.setup(() => {
        plugins.usePluginsHandlers();
        npm.useNpmPluginSource({ directory: join(directory, "plugins") });
      });
      const calls = serverCalls(server);
      const namespace = contract.PluginsRpc.namespace;
      const source = npmContract.NpmPluginSource.serialize(npmContract.NpmPluginSource.create({ spec: manifest.name }));
      await expect(calls.handleCall(`${namespace}.install`, [], source)).rejects.toThrow("Unknown call path");
      const plugin = {
        id: manifest.name, state: "enabled", activeVersion: manifest.version, source,
      };
      await expect(calls.handleCall(`${namespace}.install`, [id], source)).resolves.toMatchObject(plugin);
      const listing = new AbortController();
      const updates = calls.handleStream(
        `/stream/state-sync:${contract.PluginsStateSync.namespace}.plugins`, [id], undefined, listing.signal,
      );
      const { value: snapshot } = await updates[Symbol.asyncIterator]().next();
      listing.abort();
      expect(snapshot).toMatchObject({ type: "snapshot", snapshot: { value: [plugin] } });
      const setup = `setup:plugin:${manifest.name}\n`;
      expect(await readFile(lifecycleLog, "utf8")).toBe(setup);
      await calls.handleCall(`${namespace}.disable`, [id], { id: manifest.name });
      expect(await readFile(lifecycleLog, "utf8")).toBe(`${setup}dispose\n`);
      await calls.handleCall(`${namespace}.enable`, [id], { id: manifest.name });
      expect(await readFile(lifecycleLog, "utf8")).toBe(`${setup}dispose\n${setup}`);
    } finally {
      root.dispose();
      await database.close();
      loader.close();
    }
  } finally {
    vi.unstubAllEnvs();
    if (registry.listening) await new Promise<void>((resolve) => registry.close(() => resolve()));
    await modules.close();
    await rm(directory, { recursive: true, force: true });
  }
}, 20_000);
