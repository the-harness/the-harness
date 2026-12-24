import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vite-plus/test";
import { createHarnessModules, type HarnessModules } from "../helpers/harness-modules.ts";

type Di = typeof import("../../packages/di/src/index.ts");
type Rpc = typeof import("../../packages/rpc/src/index.ts");
type Stream = typeof import("../../packages/stream/src/index.ts");
type Transport = typeof import("../../packages/transport/src/index.ts");
type Workspace = typeof import("../../packages/workspace-fs/src/index.ts");
type Ui = typeof import("../../packages/workspace-fs/src/root.ts");
let harness: HarnessModules;
let di: Di, rpc: Rpc, stream: Stream, transport: Transport, workspace: Workspace, ui: Ui;
const dirs: string[] = [];
beforeAll(async () => {
  harness = await createHarnessModules();
  [di, rpc, stream, transport, workspace, ui] = await Promise.all([
    harness.load<Di>("/packages/di/src/index.ts"),
    harness.load<Rpc>("/packages/rpc/src/index.ts"),
    harness.load<Stream>("/packages/stream/src/index.ts"),
    harness.load<Transport>("/packages/transport/src/index.ts"),
    harness.load<Workspace>("/packages/workspace-fs/src/index.ts"),
    harness.load<Ui>("/packages/workspace-fs/src/root.ts"),
  ]);
});
afterAll(async () => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  await harness.close();
});

it("shares pending reads and reruns invalidated contents after an ignore replacement", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "harness-dir-coherence-")));
  dirs.push(dir);
  writeFileSync(join(dir, "old.txt"), "old");
  writeFileSync(join(dir, "new.txt"), "new");
  writeFileSync(join(dir, ".gitignore"), "new.txt\n");
  const scope = di.createRootScope();
  const fs = new workspace.WorkspaceFsService();
  const firstStarted = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let reads = 0;
  class TestTransport extends transport.TransportClient {
    override async call(_route: string, options: transport.TransportCallOptions = {}) {
      const input = JSON.parse(options.body as string);
      const result = await fs.readDir(input.root, input.relativePath);
      if (++reads === 1) { firstStarted.resolve(); await release.promise; }
      options.signal?.throwIfAborted();
      return JSON.stringify(result);
    }
    override async *stream(_route: string, options: transport.TransportCallOptions = {}) {
      await new Promise<void>((resolve) => options.signal?.addEventListener("abort", () => resolve(), { once: true }));
      if (false) yield "";
    }
  }
  scope.provideAll([[transport.TransportClient, TestTransport], rpc.RpcClientService, stream.StreamClientService]);
  const child = scope.createChild();
  child.provide(ui.WorkspaceRootService, di.createDescriptor(ui.WorkspaceRootService, dir));
  const root = child.get(ui.WorkspaceRootService);
  await child.ready();
  try {
    const a = root.loadDir();
    await firstStarted.promise;
    const b = root.loadDir();
    writeFileSync(join(dir, ".gitignore"), "old.txt\n");
    const c = root.loadDir("", true);
    release.resolve();
    const results = await Promise.all([a, b, c]);
    expect(reads).toBe(2);
    for (const result of results) expect(result.entries.map((entry) => entry.name)).toEqual([".gitignore", "new.txt"]);
    expect(root.getDirResult()).toEqual(results[0]);
  } finally { scope.dispose(); }
  await expect(root.loadDir()).rejects.toThrow();
  await expect(root.readFile("new.txt")).rejects.toThrow();
});

it("service retirement wakes an idle watch stream and rejects new filesystem work", async () => {
  const scope = di.createRootScope();
  scope.provide(workspace.WorkspaceFsService);
  const fs = scope.get(workspace.WorkspaceFsService);
  await scope.ready();
  const iterator = fs.watchRootsStream([]);
  const waiting = iterator.next();
  scope.dispose();
  expect(await waiting).toEqual({ value: undefined, done: true });
  await expect(fs.readDir("/tmp")).rejects.toThrow();
  expect(() => fs.subscribeRoots([], () => {})).toThrow();
});

it("reconnects the watch and refreshes cached directories after an offline ignore replacement", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "harness-dir-reconnect-")));
  dirs.push(dir);
  writeFileSync(join(dir, "before.txt"), "before");
  writeFileSync(join(dir, "after.txt"), "after");
  writeFileSync(join(dir, ".gitignore"), "after.txt\n");
  const scope = di.createRootScope();
  const fs = new workspace.WorkspaceFsService();
  const disconnect = Promise.withResolvers<void>();
  let subscriptions = 0;
  class TestTransport extends transport.TransportClient {
    override async call(_route: string, options: transport.TransportCallOptions = {}) {
      const input = JSON.parse(options.body as string);
      return JSON.stringify(await fs.readDir(input.root, input.relativePath));
    }
    override async *stream(_route: string, options: transport.TransportCallOptions = {}) {
      if (++subscriptions === 1) {
        await disconnect.promise;
        throw new Error("disconnected");
      }
      for await (const event of fs.watchRootsStream([dir], options.signal)) yield JSON.stringify(event);
    }
  }
  scope.provideAll([[transport.TransportClient, TestTransport], rpc.RpcClientService, stream.StreamClientService]);
  const child = scope.createChild();
  child.provide(ui.WorkspaceRootService, di.createDescriptor(ui.WorkspaceRootService, dir));
  const root = child.get(ui.WorkspaceRootService);
  await child.ready();
  try {
    expect((await root.loadDir()).entries.map((entry) => entry.name)).toEqual([".gitignore", "before.txt"]);
    writeFileSync(join(dir, ".gitignore"), "before.txt\n");
    disconnect.resolve();
    await expect.poll(() => root.getDirResult()?.entries.map((entry) => entry.name)).toEqual([".gitignore", "after.txt"]);
    await expect.poll(() => subscriptions).toBeGreaterThanOrEqual(2);
  } finally { scope.dispose(); }
});

it("retires a root's pending reads without affecting siblings or an accepted create", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "harness-dir-retire-")));
  dirs.push(dir);
  const scope = di.createRootScope();
  const fs = new workspace.WorkspaceFsService();
  const readStarted = Promise.withResolvers<void>();
  const created = Promise.withResolvers<void>();
  const releaseCreate = Promise.withResolvers<void>();
  class TestTransport extends transport.TransportClient {
    override async call(route: string, options: transport.TransportCallOptions = {}) {
      const input = JSON.parse(options.body as string);
      if (route.endsWith(".createFile")) {
        const result = await fs.createFile(input.root, input.relativePath, input.content);
        created.resolve();
        await releaseCreate.promise;
        return JSON.stringify(result);
      }
      if (input.relativePath === "pending") {
        readStarted.resolve();
        await new Promise<never>((_, reject) => options.signal?.addEventListener("abort", () => reject(options.signal!.reason), { once: true }));
      }
      return JSON.stringify(await fs.readDir(input.root, input.relativePath));
    }
    override async *stream(_route: string, options: transport.TransportCallOptions = {}) {
      await new Promise<void>((resolve) => options.signal?.addEventListener("abort", () => resolve(), { once: true }));
      if (false) yield "";
    }
  }
  scope.provideAll([[transport.TransportClient, TestTransport], rpc.RpcClientService, stream.StreamClientService]);
  const children = [scope.createChild(), scope.createChild()];
  for (const child of children) child.provide(ui.WorkspaceRootService, di.createDescriptor(ui.WorkspaceRootService, dir));
  const [root, sibling] = children.map((child) => child.get(ui.WorkspaceRootService));
  await scope.ready();
  try {
    const pending = root!.loadDir("pending");
    const rejected = expect(pending).rejects.toThrow();
    await readStarted.promise;
    const accepted = root!.createFile("accepted.txt", "accepted");
    await created.promise;
    children[0]!.dispose();
    await rejected;
    expect(root!.getDirResult("pending")).toBeUndefined();
    expect(root!.getDirError("pending")).toBeUndefined();
    releaseCreate.resolve();
    await accepted;
    expect((await sibling!.loadDir()).entries.map((entry) => entry.name)).toEqual(["accepted.txt"]);
    await expect(root!.createFile("rejected.txt")).rejects.toThrow();
    await expect(root!.writeFile("rejected.txt", "rejected")).rejects.toThrow();
    expect((await fs.readDir(dir)).entries.map((entry) => entry.name)).toEqual(["accepted.txt"]);
  } finally { releaseCreate.resolve(); scope.dispose(); }
});
