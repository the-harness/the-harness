import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";
import { createHarnessModules, type HarnessModules } from "../helpers/harness-modules.ts";

type DiModule = typeof import("../../packages/di/src/index.ts");
type TransportModule = typeof import("../../packages/transport/src/index.ts");
type DirectTransportModule = typeof import("../../packages/transport-direct/src/index.ts");
type RpcModule = typeof import("../../packages/rpc/src/index.ts");
type StreamModule = typeof import("../../packages/stream/src/index.ts");
type FsNodeModule = typeof import("../../packages/fs-node/src/index.ts");
type FsExecutorModule = typeof import("../../packages/fs-node/src/executor/index.ts");

let harness: HarnessModules;
let di: DiModule;
let transport: TransportModule;
let directTransport: DirectTransportModule;
let rpc: RpcModule;
let stream: StreamModule;
let fsNode: FsNodeModule;
let fsExecutor: FsExecutorModule;

let workDir: string;

beforeAll(async () => {
  harness = await createHarnessModules();
  [di, transport, directTransport, rpc, stream, fsNode, fsExecutor] = await Promise.all([
    harness.load<DiModule>("/packages/di/src/index.ts"),
    harness.load<TransportModule>("/packages/transport/src/index.ts"),
    harness.load<DirectTransportModule>("/packages/transport-direct/src/index.ts"),
    harness.load<RpcModule>("/packages/rpc/src/index.ts"),
    harness.load<StreamModule>("/packages/stream/src/index.ts"),
    harness.load<FsNodeModule>("/packages/fs-node/src/index.ts"),
    harness.load<FsExecutorModule>("/packages/fs-node/src/executor/index.ts"),
  ]);
});

afterAll(async () => {
  await harness.close();
});

beforeEach(() => {
  workDir = mkdtempSync(path.join(tmpdir(), "harness-node-fs-"));
});

afterEach(() => {
  rmSync(workDir, { recursive: true, force: true });
});

describe("NodeFsService", () => {
  it("supports write({ create, overwrite, expectedVersion }), stat().writable, container fsInstanceId, and conflict detection", async () => {
    const stateDirA = path.join(workDir, "state-a");
    const stateDirB = path.join(workDir, "state-b");
    const scopeA = di.Scope.createRoot();
    const scopeB = di.Scope.createRoot();
    try {
      scopeA.provideAll([di.createDescriptor(fsNode.NodeFsService, { stateDir: stateDirA })]);
      scopeB.provideAll([di.createDescriptor(fsNode.NodeFsService, { stateDir: stateDirB })]);
      await Promise.all([scopeA.ready(), scopeB.ready()]);

      const nodeFsA = scopeA.get(fsNode.NodeFsService);
      const nodeFsB = scopeB.get(fsNode.NodeFsService);
      expect(nodeFsA.fsInstanceId).toMatch(/^fsi_[a-f0-9]{24}$/);
      expect(nodeFsA.fsInstanceId).not.toBe(nodeFsB.fsInstanceId);

      // Restarting with the same stateDir preserves fsInstanceId
      const scopeARestart = di.Scope.createRoot();
      scopeARestart.provideAll([di.createDescriptor(fsNode.NodeFsService, { stateDir: stateDirA })]);
      await scopeARestart.ready();
      expect(scopeARestart.get(fsNode.NodeFsService).fsInstanceId).toBe(nodeFsA.fsInstanceId);
      scopeARestart.dispose();

      // Container-mode fsInstanceId uses container-local path and changes on rebuild
      const containerPath = path.join(workDir, "container-instance-id");
      const containerId1 = await fsNode.resolveFsInstanceId({
        isContainer: true,
        containerStatePath: containerPath,
      });
      const containerId1Restart = await fsNode.resolveFsInstanceId({
        isContainer: true,
        containerStatePath: containerPath,
      });
      expect(containerId1Restart).toBe(containerId1);
      rmSync(containerPath);
      const containerId2Rebuilt = await fsNode.resolveFsInstanceId({
        isContainer: true,
        containerStatePath: containerPath,
      });
      expect(containerId2Rebuilt).not.toBe(containerId1);

      const filePath = path.join(workDir, "nested", "dir", "doc.txt");
      // Default create=false fails with not-found on missing file
      await expect(nodeFsA.write(filePath, new TextEncoder().encode("hi"))).rejects.toMatchObject({
        name: "NodeFsError",
        kind: "not-found",
      });

      // Exclusive create ({ create: true, overwrite: false }) creates parent dirs and rejects duplicates
      const created = await nodeFsA.write(filePath, new TextEncoder().encode("v1"), {
        create: true,
        overwrite: false,
      });
      expect(created.version).toContain(`${nodeFsA.fsInstanceId}:`);
      await expect(
        nodeFsA.write(filePath, new TextEncoder().encode("dup"), {
          create: true,
          overwrite: false,
        }),
      ).rejects.toMatchObject({
        name: "NodeFsError",
        kind: "already-exists",
      });

      // stat() populates writable
      const writableStat = await nodeFsA.stat(filePath);
      expect(writableStat.type).toBe("file");
      expect(writableStat.writable).toBe(true);

      if (process.platform !== "win32" && process.getuid?.() !== 0) {
        const roFile = path.join(workDir, "readonly.txt");
        writeFileSync(roFile, "ro");
        chmodSync(roFile, 0o444);
        const roStat = await nodeFsA.stat(roFile);
        expect(roStat.writable).toBe(false);
        chmodSync(roFile, 0o644);
      }

      // Matching expectedVersion succeeds and truncates cleanly when shorter
      const w1 = await nodeFsA.write(filePath, new TextEncoder().encode("hello world"), {
        expectedVersion: created.version,
      });
      const w2 = await nodeFsA.write(filePath, new TextEncoder().encode("ok"), {
        expectedVersion: w1.version,
      });
      const readBack = await nodeFsA.read(filePath);
      expect(new TextDecoder().decode(readBack.bytes)).toBe("ok");
      expect(readBack.version).toBe(w2.version);

      // Stale version fails with conflict + actualVersion
      await expect(
        nodeFsA.write(filePath, new TextEncoder().encode("stale"), { expectedVersion: w1.version }),
      ).rejects.toMatchObject({
        name: "NodeFsError",
        kind: "conflict",
        actualVersion: w2.version,
      });

      // Different fsInstanceId fails with conflict
      await expect(
        nodeFsB.write(filePath, new TextEncoder().encode("rebuilt"), { expectedVersion: w2.version }),
      ).rejects.toMatchObject({
        name: "NodeFsError",
        kind: "conflict",
      });
    } finally {
      scopeA.dispose();
      scopeB.dispose();
    }
  });

  it("enforces maxBytes on read(), rejects missing/dir before returning readStream(), supports mkdir(), and blocks root deletion", async () => {
    const scope = di.Scope.createRoot();
    try {
      scope.provideAll([di.createDescriptor(fsNode.NodeFsService, { overrideId: "fsi_test" })]);
      await scope.ready();
      const nodeFs = scope.get(fsNode.NodeFsService);

      const bigFile = path.join(workDir, "big.bin");
      writeFileSync(bigFile, Buffer.alloc(1024, 65));

      const tooLarge = await nodeFs.read(bigFile, { maxBytes: 100 });
      expect(tooLarge.tooLarge).toBe(true);
      expect(tooLarge.bytes.byteLength).toBe(0);
      expect(tooLarge.size).toBe(1024);
      expect(tooLarge.version).toContain("fsi_test:");

      // readStream() must reject BEFORE returning a ReadableStream for missing files and directories
      await expect(nodeFs.readStream(path.join(workDir, "missing.bin"))).rejects.toMatchObject({
        name: "NodeFsError",
        kind: "not-found",
      });
      await expect(nodeFs.readStream(workDir)).rejects.toMatchObject({
        name: "NodeFsError",
        kind: "invalid-path",
      });

      // Valid readStream() reads all bytes
      const streamObj = await nodeFs.readStream(bigFile);
      const reader = streamObj.getReader();
      let total = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
      }
      expect(total).toBe(1024);

      // Unary mkdir creates nested directories idempotently
      const nestedDir = path.join(workDir, "a", "b", "c");
      await nodeFs.mkdir(nestedDir);
      await nodeFs.mkdir(nestedDir);
      expect((await nodeFs.stat(nestedDir)).type).toBe("directory");

      // Hard root deletion guard and host-platform syntax enforcement
      const isWin32 = process.platform === "win32";
      const rootTarget = isWin32 ? "C:\\" : "/";
      await expect(nodeFs.delete(rootTarget, { recursive: true })).rejects.toMatchObject({
        name: "NodeFsError",
        kind: "invalid-path",
      });
      const mismatchedPaths = isWin32 ? ["/posix/path"] : ["C:\\Windows\\System32", "\\\\srv\\share\\f.txt"];
      for (const wrongPath of mismatchedPaths) {
        await expect(nodeFs.stat(wrongPath)).rejects.toMatchObject({
          name: "NodeFsError",
          kind: "invalid-path",
        });
      }
    } finally {
      scope.dispose();
    }
  });

  it("supports case-only rename and version advancement across rename", async () => {
    const scope = di.Scope.createRoot();
    try {
      scope.provideAll([di.createDescriptor(fsNode.NodeFsService, { overrideId: "fsi_rename" })]);
      await scope.ready();
      const nodeFs = scope.get(fsNode.NodeFsService);

      const originalPath = path.join(workDir, "notes.txt");
      const created = await nodeFs.write(originalPath, new TextEncoder().encode("hello"), {
        create: true,
        overwrite: false,
      });
      const renamedPath = path.join(workDir, "Notes.txt");
      const renamed = await nodeFs.rename(originalPath, renamedPath, {
        expectedVersion: created.version,
      });
      expect(renamed.path).toBe(renamedPath);
      expect(renamed.version).toBeDefined();

      const updated = await nodeFs.write(renamedPath, new TextEncoder().encode("updated"), {
        expectedVersion: renamed.version,
      });
      expect(updated.size).toBe(7);
    } finally {
      scope.dispose();
    }
  });

  it("registers NodeFsRpcContract and NodeFsStreamContract on root ServerTransport via @harness/fs-node/executor setup()", async () => {
    const serverScope = di.Scope.createRoot({ id: "executor-root" });
    const clientScope = di.Scope.createRoot({ id: "z-client" });
    try {
      serverScope.provideAll([
        [transport.ServerTransport, transport.RootServerTransport],
        rpc.RpcServerService,
        stream.StreamServerService,
      ]);
      serverScope.setup(() => {
        fsExecutor.setup();
      });
      await serverScope.ready();

      const rootTransport = serverScope.get(transport.ServerTransport) as InstanceType<
        TransportModule["RootServerTransport"]
      >;
      clientScope.provideAll([
        [
          transport.TransportClient,
          di.createDescriptor(directTransport.DirectTransportClient, rootTransport),
        ],
        rpc.RpcClientService,
        stream.StreamClientService,
      ]);
      await clientScope.ready();

      const nodeClient = clientScope.run(() =>
        di.inject(rpc.RpcClientService).use(fsNode.NodeFsRpcContract),
      );
      const info = fsNode.unwrapNodeFsRpcOutcome(await nodeClient.info());
      expect("platform" in info).toBe(false);
      expect(info.fsInstanceId).toMatch(/^fsi_/);

      const execDir = path.join(workDir, "exec-dir", "nested");
      fsNode.unwrapNodeFsRpcOutcome(await nodeClient.mkdir({ path: execDir }));
      expect(fsNode.unwrapNodeFsRpcOutcome(await nodeClient.stat({ path: execDir })).type).toBe(
        "directory",
      );

      const execFile = path.join(execDir, "exec.txt");
      fsNode.unwrapNodeFsRpcOutcome(
        await nodeClient.write({
          path: execFile,
          bytes: new TextEncoder().encode("from-executor"),
          create: true,
          overwrite: false,
        }),
      );
      const read = fsNode.unwrapNodeFsRpcOutcome(await nodeClient.read({ path: execFile }));
      expect(new TextDecoder().decode(read.bytes)).toBe("from-executor");

      // Missing file on readStream rejects with [NODE_FS_ERROR] decodable via decodeNodeFsStreamError
      const missingStreamErr = await nodeClient
        .readStream({ path: path.join(workDir, "nope.txt") })
        .catch((err: unknown) => err);
      const decoded = fsNode.decodeNodeFsStreamError(missingStreamErr);
      expect(decoded).toBeInstanceOf(fsNode.NodeFsError);
      expect(decoded!.kind).toBe("not-found");
    } finally {
      clientScope.dispose();
      serverScope.dispose();
    }
  });
});
