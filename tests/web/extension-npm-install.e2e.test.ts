import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it, vi } from "vite-plus/test";
import { serverCalls } from "../helpers/server-calls.ts";
import { createHttpFixtureServer } from "../helpers/test-lifecycle.ts";

import * as di from "../../packages/di/src/index.ts";
import * as npm from "../../packages/extensions-npm/src/index.ts";
import * as npmSetups from "../../packages/extensions-npm/src/setups.ts";
import * as npmContract from "../../packages/extensions-npm/src/types.ts";
import * as extensions from "../../packages/extensions/src/index.ts";
import * as extensionSetups from "../../packages/extensions/src/setups.ts";
import * as contract from "../../packages/extensions/src/types.ts";
import * as identity from "../../packages/harness-identity/src/index.ts";
import * as runtime from "../../packages/module-loader/src/index.ts";
import * as rpc from "../../packages/rpc/src/index.ts";
import * as sqlite from "../../packages/sqlite/src/index.ts";
import * as stateSync from "../../packages/state-sync/src/index.ts";
import * as stream from "../../packages/stream/src/index.ts";
import * as transport from "../../packages/transport/src/index.ts";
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
  let baseUrl = "";
  let tarball: Buffer;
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
    const { url } = await createHttpFixtureServer((request, response) => {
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
    baseUrl = url;
    vi.stubEnv("npm_config_registry", baseUrl);
    vi.stubEnv("npm_config_cache", cache);

    const root = di.Scope.createRoot();
    root.provideAll([
      di.createDescriptor(sqlite.SqliteService, { path: ":memory:" }),
      identity.HarnessIdentityService,
      [transport.ServerTransport, transport.RootServerTransport],
      runtime.ModuleLoaderService,
    ]);
    await root.ready();
    const database = root.get(sqlite.SqliteService);
    try {
      const server = root.get(transport.ServerTransport) as InstanceType<typeof transport.RootServerTransport>;
      const id = contract.extensionsScope;
      const scope = root.createChild({ id });
      scope.provideAll([
        [transport.ServerTransport, server.childScope(id)],
        rpc.RpcServerService,
        stream.StreamServerService,
        stateSync.StateSyncServerService,
        extensions.ExtensionService,
        npm.NpmExtensionSourceService,
      ]);
      scope.setup(() => {
        extensionSetups.useExtensionsRpcHandlers();
        extensionSetups.useExtensionsStateSyncHandlers();
        npmSetups.useNpmExtensionSourceProvider({ directory: join(directory, "extensions") });
        npmSetups.useNpmExtensionsRpcHandlers();
        npmSetups.useNpmExtensionsStateSyncHandlers();
      });
      const calls = serverCalls(server);
      const namespace = contract.ExtensionsRpc.namespace;
      const source = npmContract.NpmExtensionSource.serialize(npmContract.NpmExtensionSource.create({ spec: manifest.name }));
      await expect(calls.handleCall(`${namespace}.install`, [], source)).rejects.toThrow("Unknown call route");
      const extension = {
        id: manifest.name, state: "enabled", activeVersion: manifest.version, source,
      };
      await expect(calls.handleCall(`${namespace}.install`, [id], source)).resolves.toMatchObject(extension);
      const listing = new AbortController();
      const updates = calls.handleStream(
        `/stream/state-sync:${contract.ExtensionsStateSync.namespace}.extensions`, [id], undefined, listing.signal,
      );
      const { value: snapshot } = await updates[Symbol.asyncIterator]().next();
      listing.abort();
      expect(snapshot).toMatchObject({ type: "snapshot", snapshot: { value: [extension] } });
      const setup = `setup:extension:${manifest.name}\n`;
      expect(await readFile(lifecycleLog, "utf8")).toBe(setup);
      await calls.handleCall(`${namespace}.disable`, [id], { id: manifest.name });
      expect(await readFile(lifecycleLog, "utf8")).toBe(`${setup}dispose\n`);
      await calls.handleCall(`${namespace}.enable`, [id], { id: manifest.name });
      expect(await readFile(lifecycleLog, "utf8")).toBe(`${setup}dispose\n${setup}`);
    } finally {
      root.dispose();
      await database.close();
    }
  } finally {
    vi.unstubAllEnvs();
    await rm(directory, { recursive: true, force: true });
  }
}, 20_000);
