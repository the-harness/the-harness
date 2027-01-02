import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSSRApp, h, type Component } from "vue";
import { renderToString } from "vue/server-renderer";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { AgentLoop } from "../../packages/agent-loop/src/index.ts";
import { toToolCallItem } from "../../packages/chat-transcript/src/transcript.ts";
import { NestedToolCallsField } from "../../packages/chat-transcript/src/types.ts";
import {
  useCodexCodeModeServices,
  useCodexCodeModeToolExecuteHook,
} from "../../packages/codex-code-mode/src/setups.ts";
import { Context } from "../../packages/context/src/index.ts";
import { CwdService } from "../../packages/cwd/src/index.ts";
import { createDescriptor, Scope } from "../../packages/di/src/index.ts";
import {
  ExecutorManager,
  ExecutorTarget,
  ExecutorTargets,
  FS_EXECUTOR_MODULE,
  resolveToolPath as rootResolveToolPath,
  ToolExecutionTargetField,
  useExecutorOsFsProvider,
  type RemoteExecutorId,
} from "../../packages/executor-manager/src/index.ts";
import { resolveToolPath } from "../../packages/executor-manager/src/tool-target.ts";
import { createExecutorRuntime } from "../../packages/executor-runtime/src/index.ts";
import { FsService, OsFsPath, type FsExecutorId } from "../../packages/fs/src/index.ts";
import { NodeFsService } from "../../packages/fs-node/src/index.ts";
import * as fsNodeExecutor from "../../packages/fs-node/src/executor/index.ts";
import { useLocalOsFsProvider } from "../../packages/fs-node/src/setups.ts";
import { HarnessIdentityService } from "../../packages/harness-identity/src/index.ts";
import type { HarnessId } from "../../packages/harness-identity/src/types.ts";
import { LinkedTree } from "../../packages/linked-tree/src/index.ts";
import {
  ContentBlock,
  extractText,
  Message,
  MessageMeta,
  TextBlock,
  ToolCallBlock,
  ToolResultMessage,
  type ToolCallId,
} from "../../packages/llm/src/index.ts";
import { ModelProviderManager } from "../../packages/model-provider/src/index.ts";
import { ModelSelectionService } from "../../packages/model-selection/src/index.ts";
import * as piExecutor from "../../packages/pi-tools/src/executor/index.ts";
import { usePiExecutorTools } from "../../packages/pi-tools/src/setups.ts";
import {
  RemotePackageClient,
  type RemotePackageDescriptor,
} from "../../packages/remote-package/src/client.ts";
import { RpcClientService } from "../../packages/rpc/src/index.ts";
import { SqliteService } from "../../packages/sqlite/src/index.ts";
import { ToolCallService } from "../../packages/tool-call/src/index.ts";
import { RootServerTransport, TransportClient } from "../../packages/transport/src/index.ts";
import { DirectTransportClient } from "../../packages/transport-direct/src/index.ts";
import { createHarnessModules } from "../helpers/harness-modules.ts";
import { ModelInput } from "../../packages/model-input/src/index.ts";

describe("ToolExecutionTargetField stamping, path resolution, and UI card dispatch", () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  async function createWorkerRuntime(scopeId: string) {
    const runtime = await createExecutorRuntime({
      scopeId,
      services: [
        [TransportClient, createDescriptor(DirectTransportClient, new RootServerTransport())],
        RpcClientService,
        createDescriptor(RemotePackageClient, {
          loader: {
            loadCached: async <T>(descriptor: RemotePackageDescriptor) => {
              if (descriptor.id === "@harness/pi-tools/executor") return piExecutor as T;
              if (descriptor.id === FS_EXECUTOR_MODULE.id) return fsNodeExecutor as T;
              throw new Error(`Unknown remote package: ${descriptor.id}`);
            },
            loadBundle: async () => {
              throw new Error("Expected cached module");
            },
          },
        }),
      ],
    });
    cleanups.push(() => runtime.dispose());
    return runtime;
  }

  it("stamps ToolExecutionTargetField across plain local, single remote, and multi-executor prefixed calls", async () => {
    const rootDir = await mkdtemp(join(tmpdir(), "harness-tool-target-"));
    cleanups.push(() => rm(rootDir, { recursive: true, force: true }));
    const localDir = join(rootDir, "local");
    const devADir = join(rootDir, "dev-a");
    const devBDir = join(rootDir, "dev-b");
    await Promise.all([
      mkdir(localDir, { recursive: true }),
      mkdir(devADir, { recursive: true }),
      mkdir(devBDir, { recursive: true }),
    ]);

    const runtimeA = await createWorkerRuntime("target-worker-a");
    const runtimeB = await createWorkerRuntime("target-worker-b");
    const execA = "ssh:dev-a" as RemoteExecutorId;
    const execB = "ssh:dev-b" as RemoteExecutorId;

    const hostScope = Scope.createRoot({ id: "tool-target-host" });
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

    const selfId = hostScope.get(HarnessIdentityService).id;
    const executors = hostScope.get(ExecutorManager);
    executors.register(runtimeA.toRegistration(execA));
    executors.register(runtimeB.toRegistration(execB));

    // Case 1: plain local fallback (!targets -> CwdService)
    const plainLocalScope = hostScope.createChild({ id: "plain-local-session" });
    cleanups.push(() => plainLocalScope.dispose());
    plainLocalScope.provideAll([createDescriptor(CwdService, localDir), ToolCallService]);
    plainLocalScope.setup(() => {
      usePiExecutorTools();
    });
    await plainLocalScope.ready();

    const [plainWrite] = await plainLocalScope.get(ToolCallService).execute([
      ToolCallBlock.create({
        id: "plain-w" as ToolCallId,
        name: "write",
        arguments: JSON.stringify({ path: "plain.txt", content: "hello-plain" }),
      }),
    ]);
    expect(plainWrite!.isError).toBe(false);
    const plainTarget = plainWrite!.meta.get(ToolExecutionTargetField);
    expect(plainTarget?.cwd).toBeInstanceOf(OsFsPath);
    expect(plainTarget?.cwd.harnessId).toBe(selfId);
    expect(plainTarget?.cwd.executorId).toBeUndefined();
    expect(plainTarget?.cwd.path).toBe(localDir);
    expect(plainTarget?.toolName).toBeUndefined();
    expect(plainTarget?.prefix).toBeUndefined();

    // Case 2: single remote target (unprefixed)
    const singleRemoteScope = hostScope.createChild({ id: "single-remote-session" });
    cleanups.push(() => singleRemoteScope.dispose());
    singleRemoteScope.provideAll([
      createDescriptor(CwdService, localDir),
      ToolCallService,
      createDescriptor(ExecutorTarget, execA, devADir),
    ]);
    singleRemoteScope.setup(() => {
      usePiExecutorTools();
    });
    await singleRemoteScope.ready();

    const [singleWrite] = await singleRemoteScope.get(ToolCallService).execute([
      ToolCallBlock.create({
        id: "single-w" as ToolCallId,
        name: "write",
        arguments: JSON.stringify({ path: "single.txt", content: "hello-single" }),
      }),
    ]);
    expect(singleWrite!.isError).toBe(false);
    const singleTarget = singleWrite!.meta.get(ToolExecutionTargetField);
    expect(singleTarget?.cwd.harnessId).toBe(selfId);
    expect(singleTarget?.cwd.executorId).toBe(execA);
    expect(singleTarget?.cwd.path).toBe(devADir);
    expect(singleTarget?.toolName).toBeUndefined();
    expect(singleTarget?.prefix).toBeUndefined();

    // Case 3: multiple ExecutorTargets (prefixed)
    const multiScope = hostScope.createChild({ id: "multi-target-session" });
    cleanups.push(() => multiScope.dispose());
    multiScope.provideAll([
      createDescriptor(CwdService, localDir),
      ToolCallService,
      createDescriptor(ExecutorTargets, [
        new ExecutorTarget("local", localDir, "local"),
        new ExecutorTarget(execA, devADir, "dev_a"),
        new ExecutorTarget(execB, devBDir, "dev_b"),
      ]),
    ]);
    multiScope.setup(() => {
      usePiExecutorTools();
    });
    await multiScope.ready();

    const tools = multiScope.get(ToolCallService);
    const call = async (id: string, name: string, args: Record<string, unknown>) => {
      const block = ToolCallBlock.create({
        id: id as ToolCallId,
        name,
        arguments: JSON.stringify(args),
      });
      const [result] = await tools.execute([block]);
      return { block, result: result! };
    };

    const aWrite = await call("w-a", "dev_a__write", { path: "@main.ts", content: "const x = 1;\n" });
    expect(aWrite.result.isError, extractText(aWrite.result.content)).toBe(false);
    const bWrite = await call("w-b", "dev_b__write", { path: "main.ts", content: "const x = 2;\n" });
    expect(bWrite.result.isError, extractText(bWrite.result.content)).toBe(false);
    const aRead = await call("r-a", "dev_a__read", { path: "main.ts" });
    expect(aRead.result.isError, extractText(aRead.result.content)).toBe(false);
    expect(extractText(aRead.result.content)).toBe("const x = 1;\n");

    const aMissing = await call("r-miss", "dev_a__read", { path: "does-not-exist.ts" });
    expect(aMissing.result.isError).toBe(true);

    const aTarget = aRead.result.meta.get(ToolExecutionTargetField);
    const bTarget = bWrite.result.meta.get(ToolExecutionTargetField);
    const errTarget = aMissing.result.meta.get(ToolExecutionTargetField);

    expect(aTarget).toMatchObject({ toolName: "read", prefix: "dev_a" });
    expect(aTarget?.cwd.harnessId).toBe(selfId);
    expect(aTarget?.cwd.executorId).toBe(execA);
    expect(aTarget?.cwd.path).toBe(devADir);

    expect(bTarget).toMatchObject({ toolName: "write", prefix: "dev_b" });
    expect(bTarget?.cwd.executorId).toBe(execB);
    expect(bTarget?.cwd.path).toBe(devBDir);

    expect(errTarget).toMatchObject({ toolName: "read", prefix: "dev_a" });
    expect(errTarget?.cwd.executorId).toBe(execA);

    // Serialization round-trip preserves ToolExecutionTargetField and OsFsPath
    const restored = Message.deserialize(Message.serialize(aRead.result)) as ToolResultMessage;
    const restoredTarget = restored.meta.get(ToolExecutionTargetField);
    expect(restoredTarget?.cwd).toBeInstanceOf(OsFsPath);
    expect(restoredTarget?.cwd.equals(aTarget!.cwd)).toBe(true);
    expect(restoredTarget?.toolName).toBe("read");
    expect(restoredTarget?.prefix).toBe("dev_a");

    // ChatTranscript toToolCallItem forwards meta generically for top-level and nested calls
    const itemA = toToolCallItem(aRead.block, restored);
    expect(itemA.name).toBe("dev_a__read");
    expect(itemA.meta?.get(ToolExecutionTargetField)?.toolName).toBe("read");
    expect(itemA.meta?.get(ToolExecutionTargetField)?.cwd.equals(aTarget!.cwd)).toBe(true);

    const parentBlock = ToolCallBlock.create({
      id: "parent-exec" as ToolCallId,
      name: "exec",
      arguments: "",
    });
    const parentResult = ToolResultMessage.create({
      toolCallId: parentBlock.id,
      toolName: "exec",
      content: [TextBlock.create({ text: "done" })],
      meta: new MessageMeta().set(NestedToolCallsField, [
        {
          call: ContentBlock.serialize(bWrite.block),
          result: Message.serialize(bWrite.result),
        },
      ]),
    });
    const parentItem = toToolCallItem(parentBlock, parentResult);
    expect(parentItem.children).toHaveLength(1);
    expect(parentItem.children![0]!.meta?.get(ToolExecutionTargetField)?.cwd.equals(bTarget!.cwd)).toBe(
      true,
    );
  });

  it("preserves ToolExecutionTargetField when codex-code-mode rewrites failed and pending exec results", async () => {
    const scope = Scope.createRoot({ id: "codex-meta-test" });
    cleanups.push(() => scope.dispose());
    scope.provideAll([
      createDescriptor(SqliteService, { path: ":memory:" }),
      LinkedTree,
      Context,
      ModelProviderManager,
      ModelSelectionService,
      ModelInput, AgentLoop,
      ToolCallService,
    ]);
    scope.setup(() => {
      useCodexCodeModeServices();
      useCodexCodeModeToolExecuteHook();
    });
    await scope.ready();

    const toolCall = scope.get(ToolCallService);
    const cwd = OsFsPath.create({ harnessId: "h_codex" as HarnessId, path: "/workspace" });
    const execMeta = new MessageMeta().set(ToolExecutionTargetField, { cwd });

    const failedResult = await toolCall.hooks.execute.run(
      {
        call: ToolCallBlock.create({ id: "exec-1" as ToolCallId, name: "exec", arguments: "" }),
        abortSignal: AbortSignal.any([]),
        steerSignal: AbortSignal.any([]),
        caller: undefined as never,
      },
      async () =>
        ToolResultMessage.create({
          toolCallId: "exec-1" as ToolCallId,
          toolName: "exec",
          content: [TextBlock.create({ text: "Script failed\nReferenceError" })],
          isError: false,
          meta: execMeta,
        }),
    );
    expect(failedResult.isError).toBe(true);
    expect(failedResult.meta.get(ToolExecutionTargetField)?.cwd.equals(cwd)).toBe(true);

    const pendingResult = await toolCall.hooks.execute.run(
      {
        call: ToolCallBlock.create({ id: "exec-2" as ToolCallId, name: "exec", arguments: "" }),
        abortSignal: AbortSignal.any([]),
        steerSignal: AbortSignal.any([]),
        caller: undefined as never,
      },
      async () =>
        ToolResultMessage.create({
          toolCallId: "exec-2" as ToolCallId,
          toolName: "exec",
          content: [TextBlock.create({ text: "Script running with cell ID cell-1" })],
          isError: false,
          meta: execMeta,
        }),
    );
    expect(pendingResult.pending).toBe(true);
    expect(pendingResult.meta.get(ToolExecutionTargetField)?.cwd.equals(cwd)).toBe(true);
  });

  it("resolves relative, POSIX, Win32 drive, and UNC tool paths against ToolExecutionTarget.cwd", () => {
    expect(rootResolveToolPath).toBe(resolveToolPath);
    const h = "h_resolve" as HarnessId;
    const remoteExec = "ssh:gpu" as FsExecutorId;
    const posixCwd = OsFsPath.create({ harnessId: h, executorId: remoteExec, path: "/repo/app" });
    const winCwd = OsFsPath.create({ harnessId: h, path: "C:\\work\\app" });

    expect(resolveToolPath("src/main.ts", posixCwd)?.path).toBe("/repo/app/src/main.ts");
    expect(resolveToolPath("src/main.ts", posixCwd)?.executorId).toBe(remoteExec);
    expect(resolveToolPath("../shared/util.ts", posixCwd)?.path).toBe("/repo/shared/util.ts");
    expect(resolveToolPath("/etc/hosts", posixCwd)?.path).toBe("/etc/hosts");
    expect(resolveToolPath("/repo/a/../b.ts", posixCwd)?.path).toBe("/repo/b.ts");
    expect(resolveToolPath("C:\\repo\\src\\..\\app.ts", winCwd)?.path).toBe("C:\\repo\\app.ts");
    expect(resolveToolPath("D:/other/file.ts", winCwd)?.path).toBe("D:\\other\\file.ts");
    expect(resolveToolPath("\\\\srv\\share\\dir\\..\\a.ts", winCwd)?.path).toBe("\\\\srv\\share\\a.ts");
    expect(resolveToolPath("sub\\index.ts", winCwd)?.path).toBe("C:\\work\\app\\sub\\index.ts");
    expect(resolveToolPath("~", posixCwd)).toBeUndefined();
    expect(resolveToolPath("~/docs/a.md", posixCwd)).toBeUndefined();
    expect(resolveToolPath("~\\docs\\a.md", winCwd)).toBeUndefined();
    expect(resolveToolPath("", posixCwd)).toBeUndefined();
    expect(resolveToolPath("\\\\srv", winCwd)).toBeUndefined();
  });

  it("renders specialized ReadTool and BashTool cards for prefixed multi-executor tools via ToolExecutionTargetField", async () => {
    const stubDir = await mkdtemp(join(tmpdir(), "harness-pi-tools-ssr-"));
    cleanups.push(() => rm(stubDir, { recursive: true, force: true }));
    const markdownStubPath = join(stubDir, "ui-markdown-stub.mjs");
    await writeFile(
      markdownStubPath,
      `import { defineComponent, h } from "vue";
export const MarkdownCodeBlock = defineComponent({
  name: "MarkdownCodeBlockStub",
  props: { code: { type: String, default: "" }, lang: { type: String, default: "" }, framed: Boolean },
  setup(props) {
    return () => h("pre", { class: "stub-code-block" }, props.code);
  },
});
`,
      "utf-8",
    );

    const harness = await createHarnessModules({
      aliases: [{ find: /^@harness\/ui-markdown$/, replacement: markdownStubPath }],
    });
    cleanups.push(() => harness.close());
    const [
      { default: PiToolsContribution },
      { OsFsPath: LoadedOsFsPath },
      { MessageMeta: LoadedMessageMeta },
      { ToolExecutionTargetField: LoadedTargetField },
      { scopeKey },
    ] = await Promise.all([
      harness.load<{ default: Component }>("/packages/pi-tools/src/ui/PiToolsContribution.vue"),
      harness.load<typeof import("../../packages/fs/src/index.ts")>("/packages/fs/src/index.ts"),
      harness.load<typeof import("../../packages/llm/src/index.ts")>("/packages/llm/src/index.ts"),
      harness.load<typeof import("../../packages/executor-manager/src/tool-target.ts")>(
        "/packages/executor-manager/src/tool-target.ts",
      ),
      harness.load<typeof import("../../packages/ui-di/src/index.ts")>(
        "/packages/ui-di/src/index.ts",
      ),
    ]);

    const fakeScope = {
      get: () => ({
        sessions: { value: [] },
        getWorkspace: () => undefined,
        error: () => undefined,
        success: () => undefined,
      }),
      getOptional: () => undefined,
    };

    const remoteCwd = LoadedOsFsPath.create({
      harnessId: "h_ui" as HarnessId,
      executorId: "ssh:dev-a" as FsExecutorId,
      path: "/repo",
    });

    const readApp = createSSRApp({
      render: () =>
        h(PiToolsContribution, {
          tool: {
            id: "tc-1" as ToolCallId,
            name: "dev_a__read",
            status: "ok",
            target: "src/main.ts",
            output: "export const ok = true;",
            meta: new LoadedMessageMeta().set(LoadedTargetField, {
              cwd: remoteCwd,
              toolName: "read",
              prefix: "dev_a",
            }),
          },
        }),
    });
    readApp.provide(scopeKey, fakeScope as never);
    const readHtml = await renderToString(readApp);
    expect(readHtml).toContain("Read");
    expect(readHtml).toContain("src/main.ts");
    expect(readHtml).not.toContain("dev_a__read");

    const bashApp = createSSRApp({
      render: () =>
        h(PiToolsContribution, {
          tool: {
            id: "tc-2" as ToolCallId,
            name: "dev_a__bash",
            status: "ok",
            target: "echo hi",
            output: "hi\n",
            meta: new LoadedMessageMeta().set(LoadedTargetField, {
              cwd: remoteCwd,
              toolName: "bash",
              prefix: "dev_a",
            }),
          },
        }),
    });
    bashApp.provide(scopeKey, fakeScope as never);
    const bashHtml = await renderToString(bashApp);
    expect(bashHtml).toContain("Bash");
    expect(bashHtml).toContain("echo hi");
    expect(bashHtml).not.toContain("dev_a__bash");
  });
});
