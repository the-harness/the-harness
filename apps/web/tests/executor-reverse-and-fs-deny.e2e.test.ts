import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createDescriptor, type Descriptor, inject, Scope } from "@harness/di";
import type { ExecutorRegistration } from "@harness/executor-manager";
import { RemotePackageRpc, RemotePackageService } from "@harness/remote-package";
import {
  createRemotePackageServerTransport,
  useRemotePackageHandlers,
} from "@harness/remote-package/setups";
import { defineRpcContract, rpc, RpcClientService, RpcServerService } from "@harness/rpc";
import {
  dispatchServerCall,
  RootServerTransport,
  ServerTransport,
  TransportClient,
} from "@harness/transport";
import { DirectTransportClient } from "../../../packages/transport-direct/src/index.ts";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import { createServerModuleLoader } from "../server-modules.ts";
import { createWebServer, type WebServer } from "../server.ts";

const webRoot = fileURLToPath(new URL("../", import.meta.url));
const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));

const HostSessionsProbeContract = defineRpcContract("sessions", {
  create: rpc.call(z.object({ title: z.string() }), z.object({ id: z.string() })),
});

describe("SSH executor reverse transport isolation & Vite .harness fs.deny", () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  it("exposes only fetchBundle and readFile on createRemotePackageServerTransport()", async () => {
    const tempDir = await mkdtemp(join(tmpdir(), "harness-remote-pkg-reverse-"));
    cleanups.push(() => rm(tempDir, { recursive: true, force: true }));

    const entryFile = join(tempDir, "entry.ts");
    const sourceText = "export const answer = 42;\n";
    await writeFile(entryFile, sourceText, "utf8");

    const hostScope = Scope.createRoot({ id: "host" });
    cleanups.push(() => hostScope.dispose());
    hostScope.provideAll([
      [ServerTransport, RootServerTransport],
      RpcServerService,
      RemotePackageService,
    ]);
    hostScope.setup(() => {
      useRemotePackageHandlers();
      inject(RpcServerService).useHandlers(HostSessionsProbeContract, {
        create: ({ title }) => ({ id: `created:${title}` }),
      });
    });
    await hostScope.ready();

    const remotePackages = hostScope.get(RemotePackageService);
    cleanups.push(
      remotePackages.register({
        id: "test/reverse-pkg",
        entry: entryFile,
        revision: "rev-1",
        root: tempDir,
      }),
    );

    const hostTransport = hostScope.get(ServerTransport) as RootServerTransport;
    const reverseTransport = hostScope.run(() => createRemotePackageServerTransport());
    await hostScope.ready();

    expect(reverseTransport).toBeInstanceOf(RootServerTransport);
    expect(reverseTransport).not.toBe(hostTransport);

    // Host transport mounts host RPCs and bundleRemote.
    await expect(
      dispatchServerCall(hostTransport, "rpc:sessions.create", {
        body: JSON.stringify({ title: "host-ok" }),
      }),
    ).resolves.toBe(JSON.stringify({ id: "created:host-ok" }));
    await expect(
      dispatchServerCall(hostTransport, "rpc:remote-package.bundleRemote", {
        body: JSON.stringify({ harnessId: "h1", id: "test/reverse-pkg", externals: [] }),
      }),
    ).rejects.toThrow("Remote source bundling is unavailable without a harness resolver.");

    // Isolated reverse transport serves fetchBundle and readFile.
    const reverseClientScope = Scope.createRoot({ id: "reverse-client" });
    cleanups.push(() => reverseClientScope.dispose());
    reverseClientScope.provideAll([
      [TransportClient, createDescriptor(DirectTransportClient, reverseTransport)],
      RpcClientService,
    ]);
    await reverseClientScope.ready();
    const pkgClient = reverseClientScope.run(() =>
      inject(RpcClientService).use(RemotePackageRpc),
    );

    const fetched = await pkgClient.fetchBundle({
      id: "test/reverse-pkg",
      externals: [],
      platform: "node",
    });
    expect(fetched.kind).toBe("bundle");
    if (fetched.kind === "bundle") {
      expect(fetched.bundle.revision).toBe("rev-1");
    }

    const encodedFile = await pkgClient.readFile({
      id: "test/reverse-pkg",
      path: entryFile,
    });
    expect(Buffer.from(encodedFile!, "base64").toString("utf8")).toBe(sourceText);

    // Isolated reverse transport rejects bundleRemote and unrelated host RPCs as unmounted.
    await expect(
      pkgClient.bundleRemote({
        harnessId: "h1",
        id: "test/reverse-pkg",
        externals: [],
      }),
    ).rejects.toThrow("Unknown call route: rpc:remote-package.bundleRemote");

    await expect(
      dispatchServerCall(reverseTransport, "rpc:sessions.create", {
        body: JSON.stringify({ title: "intrude" }),
      }),
    ).rejects.toThrow("Unknown call route: rpc:sessions.create");
  });

  it("wires web server SSH executors to the isolated RemotePackage reverse transport and denies /.harness/** and SQLite files", async () => {
    const tempRoot = await realpath(await mkdtemp(join(tmpdir(), "harness-web-fs-deny-")));
    cleanups.push(() => rm(tempRoot, { recursive: true, force: true }));

    await symlink(join(webRoot, "src"), join(tempRoot, "src"));
    await symlink(join(webRoot, "index.html"), join(tempRoot, "index.html"));
    await symlink(join(webRoot, "node_modules"), join(tempRoot, "node_modules"));
    await writeFile(join(tempRoot, "allowed.txt"), "PUBLIC_ASSET_OK", "utf8");

    await mkdir(join(tempRoot, ".harness", "data"), { recursive: true });
    await writeFile(
      join(tempRoot, ".harness", "data", "harness.db"),
      "SECRET_SQLITE_DB_BYTES",
      "utf8",
    );
    await writeFile(
      join(tempRoot, ".harness", "data", "harness.db-wal"),
      "SECRET_SQLITE_WAL_BYTES",
      "utf8",
    );
    await writeFile(
      join(tempRoot, ".harness", "data", "harness.db-shm"),
      "SECRET_SQLITE_SHM_BYTES",
      "utf8",
    );
    await writeFile(join(tempRoot, ".harness", "secret.json"), "SECRET_HARNESS_JSON", "utf8");
    for (const ext of ["db", "sqlite", "sqlite3", "db-wal", "db-shm"]) {
      await writeFile(join(tempRoot, `toplevel.${ext}`), `SECRET_${ext}_BYTES`, "utf8");
    }

    const password = "fs-deny-regression-password";
    const keyFile = join(tempRoot, ".harness", "secret.key");
    await writeFile(keyFile, Buffer.alloc(32, 7));
    vi.stubEnv("HARNESS_DATA_DIR", ":memory:");
    vi.stubEnv("HARNESS_SECRET_STORAGE_KEY_FILE", keyFile);
    vi.stubEnv("HARNESS_PASSWORD", password);
    vi.stubEnv("HARNESS_TOKEN", "fs-deny-regression-token");

    let web: WebServer | undefined;
    web = await createWebServer({
      root: tempRoot,
      configFile: join(webRoot, "vite.config.ts"),
      server: {
        host: "127.0.0.1",
        port: 0,
        watch: null,
        preTransformRequests: false,
        fs: { allow: [repoRoot, tempRoot] },
      },
      optimizeDeps: { noDiscovery: true, include: [] },
      plugins: [
        {
          name: "test:disable-warmup",
          enforce: "pre",
          config(config) {
            if (config.server?.warmup) config.server.warmup.clientFiles = [];
          },
        },
      ],
    });
    cleanups.push(() => web?.close());
    await web.listen();

    // 1. Verify Vite server.fs.deny blocks /.harness/** and SQLite DB/WAL/SHM files over HTTP.
    const origin = `http://127.0.0.1:${(web.httpServer.address() as AddressInfo).port}`;
    const login = await fetch(`${origin}/api/auth/login`, {
      method: "POST",
      headers: { Origin: origin, "content-type": "application/json" },
      body: JSON.stringify({ password }),
    });
    expect(login.status).toBe(200);
    const cookie = login.headers.get("set-cookie")!.split(";")[0]!;
    const headers = { Cookie: cookie, Origin: origin };

    const allowed = await fetch(`${origin}/allowed.txt`, { headers });
    expect(allowed.status).toBe(200);
    expect(await allowed.text()).toBe("PUBLIC_ASSET_OK");

    const bridgedRpc = await fetch(`${origin}/api/transport/call`, {
      method: "POST",
      headers: {
        ...headers,
        "x-harness-meta": encodeURIComponent(
          JSON.stringify({ type: "call", id: "bridge-probe", route: "rpc:executor-host.list" }),
        ),
      },
    });
    expect(bridgedRpc.status).toBe(200);
    expect(await bridgedRpc.json()).toMatchObject({ ok: true });

    for (const deniedPath of [
      "/.harness/data/harness.db",
      "/.harness/data/harness.db?raw",
      "/.harness/data/harness.db-wal",
      "/.harness/data/harness.db-shm",
      "/.harness/secret.json",
      `/@fs${join(tempRoot, ".harness/data/harness.db")}`,
      "/toplevel.db",
      "/toplevel.sqlite",
      "/toplevel.sqlite3",
      "/toplevel.db-wal",
      "/toplevel.db-shm",
    ]) {
      const res = await fetch(`${origin}${deniedPath}`, { headers });
      expect(res.status, `expected 403 for ${deniedPath}`).toBe(403);
      expect(await res.text()).not.toContain("SECRET_");
    }

    // 2. Verify createServerScope / useExecutors passes isolated RemotePackage reverseServerTransport to createSshExecutor.
    const loadModule = createServerModuleLoader(web.vite);
    const [scopeMod, execMod, diMod, transportMod, accessMod] = await Promise.all([
      loadModule<typeof import("../src/server/scope.ts")>("/src/server/scope.ts"),
      loadModule<typeof import("@harness/executor-manager")>("@harness/executor-manager"),
      loadModule<typeof import("@harness/di")>("@harness/di"),
      loadModule<typeof import("@harness/transport")>("@harness/transport"),
      loadModule<typeof import("@harness/access")>("@harness/access"),
    ]);

    const registrations: ExecutorRegistration[] = [];
    const origRegister = execMod.ExecutorManager.prototype.register;
    vi.spyOn(execMod.ExecutorManager.prototype, "register").mockImplementation(function (
      this: InstanceType<typeof execMod.ExecutorManager>,
      registration: ExecutorRegistration,
    ) {
      registrations.push(registration);
      return origRegister.call(this, registration);
    });

    const serverScope = scopeMod.createServerScope({ mockLlm: true });
    cleanups.push(() => serverScope.dispose());
    await serverScope.ready();

    const ownerMeta = new transportMod.TransportMeta();
    ownerMeta.set(
      accessMod.transportAuthorityField,
      accessMod.AccessAuthority.full(accessMod.OwnerAccessPrincipal.create()),
    );

    const executorNamespace = execMod.ExecutorHostRpcContract.namespace;
    const hostTransport = serverScope.get(transportMod.ServerTransport) as RootServerTransport;
    const addedRaw = await transportMod.dispatchServerCall(
      hostTransport,
      `rpc:${executorNamespace}.addSsh`,
      {
        body: JSON.stringify({
          host: "127.0.0.1",
          port: 2222,
          label: "isolated-probe",
        }),
        meta: ownerMeta,
      },
    );
    const added = JSON.parse(addedRaw as string) as { readonly id: string };

    const captured = registrations.find((item) => item.executorId === added.id);
    expect(captured).toBeDefined();
    expect(captured!.transport).toBeInstanceOf(diMod.Descriptor);
    const sshOptions = (captured!.transport as Descriptor<unknown>).staticArguments[0] as {
      readonly reverseServerTransport?: RootServerTransport;
    };
    const reverseTransport = sshOptions.reverseServerTransport!;
    expect(reverseTransport).toBeInstanceOf(transportMod.RootServerTransport);
    expect(reverseTransport).not.toBe(hostTransport);

    const reverseFileRaw = await transportMod.dispatchServerCall(
      reverseTransport,
      "rpc:remote-package.readFile",
      {
        body: JSON.stringify({
          id: "@harness/pi-tools/executor",
          path: join(repoRoot, "packages/pi-tools/src/executor/index.ts"),
        }),
      },
    );
    expect(typeof reverseFileRaw).toBe("string");
    expect(JSON.parse(reverseFileRaw as string)).toEqual(expect.any(String));

    for (const forbiddenRoute of [
      "rpc:remote-package.bundleRemote",
      "rpc:sessions.create",
      `rpc:${executorNamespace}.list`,
    ]) {
      await expect(
        transportMod.dispatchServerCall(reverseTransport, forbiddenRoute, {
          body: JSON.stringify({}),
        }),
      ).rejects.toThrow(`Unknown call route: ${forbiddenRoute}`);
    }
  }, 30_000);
});
