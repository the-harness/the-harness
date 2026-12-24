import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { brand } from "../../packages/brand/src/index.ts";
import { CwdService } from "../../packages/cwd/src/index.ts";
import { createDescriptor, Scope } from "../../packages/di/src/index.ts";
import {
  ExecutorManager,
  ExecutorTarget,
  ExecutorTargets,
  FS_EXECUTOR_MODULE,
  useExecutorOsFsProvider,
  type RemoteExecutorId,
} from "../../packages/executor-manager/src/index.ts";
import { createExecutorRuntime } from "../../packages/executor-runtime/src/index.ts";
import { FsService } from "../../packages/fs/src/index.ts";
import { NodeFsService } from "../../packages/fs-node/src/index.ts";
import * as fsNodeExecutor from "../../packages/fs-node/src/executor/index.ts";
import { useLocalOsFsProvider } from "../../packages/fs-node/src/setups.ts";
import { HarnessIdentityService } from "../../packages/harness-identity/src/index.ts";
import { SqliteService } from "../../packages/sqlite/src/index.ts";
import { extractText, ToolCallBlock, type ToolCallId } from "../../packages/llm/src/index.ts";
import * as piExecutor from "../../packages/pi-tools/src/executor/index.ts";
import { usePiExecutorTools } from "../../packages/pi-tools/src/setups.ts";
import {
  RemotePackageClient,
  type RemotePackageDescriptor,
} from "../../packages/remote-package/src/client.ts";
import { RpcClientService } from "../../packages/rpc/src/index.ts";
import { ToolCallService } from "../../packages/tool-call/src/index.ts";
import { RootServerTransport, TransportClient } from "../../packages/transport/src/index.ts";
import { DirectTransportClient } from "../../packages/transport-direct/src/index.ts";

describe("usePiExecutorTools remote routing", () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  async function createRemotePiHost(remoteId: RemoteExecutorId, remoteDir: string) {
    const runtime = await createExecutorRuntime({
      services: [
        createDescriptor(CwdService, remoteDir),
        [TransportClient, createDescriptor(DirectTransportClient, new RootServerTransport())],
        RpcClientService,
        createDescriptor(RemotePackageClient, {
          loader: {
            loadCached: async <T>({ id }: RemotePackageDescriptor) => {
              if (id === "@harness/pi-tools/executor") return piExecutor as T;
              if (id === FS_EXECUTOR_MODULE.id) return fsNodeExecutor as T;
              throw new Error(`Unexpected module: ${id}`);
            },
            loadBundle: async () => {
              throw new Error("Expected cached module");
            },
          },
        }),
      ],
    });
    cleanups.push(() => runtime.dispose());

    const hostScope = Scope.createRoot({ id: "pi-remote-host" });
    cleanups.push(() => hostScope.dispose());
    hostScope.provideAll([
      createDescriptor(SqliteService, { path: ":memory:" }),
      HarnessIdentityService,
      NodeFsService,
      FsService,
      ExecutorManager,
    ]);
    hostScope.setup(() => {
      useLocalOsFsProvider();
      useExecutorOsFsProvider();
    });
    await hostScope.ready();
    hostScope.get(ExecutorManager).register(runtime.toRegistration(remoteId));
    return hostScope;
  }

  it("executes grep, find, and ls on the configured remote executor instead of local cwd", async () => {
    const rootDir = await mkdtemp(join(tmpdir(), "harness-pi-remote-tools-"));
    cleanups.push(() => rm(rootDir, { recursive: true, force: true }));
    const localDir = join(rootDir, "local");
    const remoteDir = join(rootDir, "remote");
    await mkdir(join(localDir, "src"), { recursive: true });
    await mkdir(join(remoteDir, "remote-sub"), { recursive: true });
    await writeFile(join(localDir, "local-only.txt"), "LOCAL_SENTINEL\n", "utf-8");
    await writeFile(join(remoteDir, "remote-only.txt"), "REMOTE_SENTINEL\n", "utf-8");
    await writeFile(join(remoteDir, "remote-sub", "nested.ts"), "export const remoteFlag = true;\n", "utf-8");

    const remoteId = brand<RemoteExecutorId>("ssh-worker");
    const hostScope = await createRemotePiHost(remoteId, remoteDir);

    const sessionScope = hostScope.createChild({ id: "pi-remote-session" });
    sessionScope.provideAll([
      createDescriptor(CwdService, localDir),
      ToolCallService,
      createDescriptor(ExecutorTarget, remoteId, remoteDir),
    ]);
    cleanups.push(() => sessionScope.dispose());
    sessionScope.setup(() => {
      usePiExecutorTools();
    });
    await sessionScope.ready();

    const tools = sessionScope.get(ToolCallService);
    const toolNames = tools.tools.map((t) => t.name);
    expect(toolNames).toEqual(["read", "bash", "edit", "write", "grep", "find", "ls"]);

    const { signal } = new AbortController();
    const runTool = async (name: string, args: Record<string, unknown>) => {
      const [result] = await tools.execute(
        [
          ToolCallBlock.create({
            id: brand<ToolCallId>(`call-${name}`),
            name,
            arguments: JSON.stringify(args),
          }),
        ],
        { abortSignal: signal },
      );
      expect(result!.isError, extractText(result!.content)).toBe(false);
      return extractText(result!.content);
    };

    const lsOut = await runTool("ls", {});
    expect(lsOut).toContain("remote-only.txt");
    expect(lsOut).toContain("remote-sub/");
    expect(lsOut).not.toContain("local-only.txt");

    const findOut = await runTool("find", { pattern: "*.ts" });
    expect(findOut).toContain("remote-sub/nested.ts");

    const grepOut = await runTool("grep", { pattern: "REMOTE_SENTINEL" });
    expect(grepOut).toContain("remote-only.txt");
    expect(grepOut).toContain("REMOTE_SENTINEL");

    const localSentinelOut = await runTool("grep", { pattern: "LOCAL_SENTINEL" });
    expect(localSentinelOut).toBe("No matches found");
  });

  it("prefixes grep, find, and ls when multiple ExecutorTargets are active", async () => {
    const rootDir = await mkdtemp(join(tmpdir(), "harness-pi-multi-target-"));
    cleanups.push(() => rm(rootDir, { recursive: true, force: true }));
    const localDir = join(rootDir, "local");
    const remoteDir = join(rootDir, "remote");
    await mkdir(localDir, { recursive: true });
    await mkdir(remoteDir, { recursive: true });
    await writeFile(join(localDir, "from-local.txt"), "hello local\n", "utf-8");
    await writeFile(join(remoteDir, "from-remote.txt"), "hello remote\n", "utf-8");

    const remoteId = brand<RemoteExecutorId>("remote-box");
    const hostScope = await createRemotePiHost(remoteId, remoteDir);

    const sessionScope = hostScope.createChild({ id: "pi-multi-session" });
    sessionScope.provideAll([
      createDescriptor(CwdService, localDir),
      ToolCallService,
      createDescriptor(ExecutorTargets, [
        new ExecutorTarget("local", localDir, "local"),
        new ExecutorTarget(remoteId, remoteDir, "remote"),
      ]),
    ]);
    cleanups.push(() => sessionScope.dispose());
    sessionScope.setup(() => {
      usePiExecutorTools();
    });
    await sessionScope.ready();

    const tools = sessionScope.get(ToolCallService);
    const { signal } = new AbortController();
    const runTool = async (name: string, args: Record<string, unknown>) => {
      const [result] = await tools.execute(
        [
          ToolCallBlock.create({
            id: brand<ToolCallId>(`call-${name}`),
            name,
            arguments: JSON.stringify(args),
          }),
        ],
        { abortSignal: signal },
      );
      expect(result!.isError, extractText(result!.content)).toBe(false);
      return extractText(result!.content);
    };

    const localLs = await runTool("local__ls", {});
    expect(localLs).toContain("from-local.txt");
    expect(localLs).not.toContain("from-remote.txt");

    const remoteLs = await runTool("remote__ls", {});
    expect(remoteLs).toContain("from-remote.txt");
    expect(remoteLs).not.toContain("from-local.txt");

    const remoteGrep = await runTool("remote__grep", { pattern: "hello remote" });
    expect(remoteGrep).toContain("from-remote.txt");

    const remoteFind = await runTool("remote__find", { pattern: "*.txt" });
    expect(remoteFind).toContain("from-remote.txt");
    expect(remoteFind).not.toContain("from-local.txt");
  });
});
