import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { z } from "zod";
import { createHarnessModules, type HarnessModules } from "../helpers/harness-modules.ts";

type AgentLoopModule = typeof import("../../packages/agent-loop/src/index.ts");
type BrandModule = typeof import("../../packages/brand/src/index.ts");
type CodexCodeModeModule = typeof import("../../packages/codex-code-mode/src/index.ts");
type CodexCodeModeSetupsModule = typeof import("../../packages/codex-code-mode/src/setups.ts");
type CodexToolsModule = typeof import("../../packages/codex-tools/src/index.ts");
type CompactionModule = typeof import("../../packages/pi-compaction/src/index.ts");
type ContextModule = typeof import("../../packages/context/src/index.ts");
type ContextSizeModule = typeof import("../../packages/context-size/src/index.ts");
type RemoteExecutorId = import("../../packages/executor-manager/src/index.ts").RemoteExecutorId;
type ExecutorManagerModule = typeof import("../../packages/executor-manager/src/index.ts");
type SessionExecutorModule = typeof import("../../packages/session-executor/src/index.ts");
type DiModule = typeof import("../../packages/di/src/index.ts");
type LinkedTreeModule = typeof import("../../packages/linked-tree/src/index.ts");
type LlmModule = typeof import("../../packages/llm/src/index.ts");
type ToolCallId = import("../../packages/llm/src/index.ts").ToolCallId;
type LlmToolUpdateModule = typeof import("../../packages/llm-tool-update/src/index.ts");
type MockLlmModule = typeof import("../../packages/mock-llm/src/index.ts");
type ModelProviderModule = typeof import("../../packages/model-provider/src/index.ts");
type ModelSelectionModule = typeof import("../../packages/model-selection/src/index.ts");
type SqliteModule = typeof import("../../packages/sqlite/src/index.ts");
type ToolCallModule = typeof import("../../packages/tool-call/src/index.ts");
type ToolCallSetupsModule = typeof import("../../packages/tool-call/src/setups.ts");

let harness: HarnessModules;
let agentLoop: AgentLoopModule;
let brandModule: BrandModule;
let codeModeModule: CodexCodeModeModule;
let codeModeSetups: CodexCodeModeSetupsModule;
let codexToolsModule: CodexToolsModule;
let compactionModule: CompactionModule;
let contextModule: ContextModule;
let contextSize: ContextSizeModule;
let di: DiModule;
let executorManager: ExecutorManagerModule;
let sessionExecutor: SessionExecutorModule;
let linkedTree: LinkedTreeModule;
let llm: LlmModule;
let llmToolUpdate: LlmToolUpdateModule;
let mockLlm: MockLlmModule;
let modelProvider: ModelProviderModule;
let modelSelection: ModelSelectionModule;
let sqlite: SqliteModule;
let toolCallModule: ToolCallModule;
let toolCallSetups: ToolCallSetupsModule;

beforeAll(async () => {
  harness = await createHarnessModules();
  [
    agentLoop,
    brandModule,
    codeModeModule,
    codeModeSetups,
    codexToolsModule,
    compactionModule,
    contextModule,
    contextSize,
    di,
    executorManager,
    sessionExecutor,
    linkedTree,
    llm,
    llmToolUpdate,
    mockLlm,
    modelProvider,
    modelSelection,
    sqlite,
    toolCallModule,
    toolCallSetups,
  ] = await Promise.all([
    harness.load<AgentLoopModule>("/packages/agent-loop/src/index.ts"),
    harness.load<BrandModule>("/packages/brand/src/index.ts"),
    harness.load<CodexCodeModeModule>("/packages/codex-code-mode/src/index.ts"),
    harness.load<CodexCodeModeSetupsModule>("/packages/codex-code-mode/src/setups.ts"),
    harness.load<CodexToolsModule>("/packages/codex-tools/src/index.ts"),
    harness.load<CompactionModule>("/packages/pi-compaction/src/index.ts"),
    harness.load<ContextModule>("/packages/context/src/index.ts"),
    harness.load<ContextSizeModule>("/packages/context-size/src/index.ts"),
    harness.load<DiModule>("/packages/di/src/index.ts"),
    harness.load<ExecutorManagerModule>("/packages/executor-manager/src/index.ts"),
    harness.load<SessionExecutorModule>("/packages/session-executor/src/index.ts"),
    harness.load<LinkedTreeModule>("/packages/linked-tree/src/index.ts"),
    harness.load<LlmModule>("/packages/llm/src/index.ts"),
    harness.load<LlmToolUpdateModule>("/packages/llm-tool-update/src/index.ts"),
    harness.load<MockLlmModule>("/packages/mock-llm/src/index.ts"),
    harness.load<ModelProviderModule>("/packages/model-provider/src/index.ts"),
    harness.load<ModelSelectionModule>("/packages/model-selection/src/index.ts"),
    harness.load<SqliteModule>("/packages/sqlite/src/index.ts"),
    harness.load<ToolCallModule>("/packages/tool-call/src/index.ts"),
    harness.load<ToolCallSetupsModule>("/packages/tool-call/src/setups.ts"),
  ]);
});

afterAll(async () => {
  await harness.close();
});

function setupCodeMode(
  options: Parameters<CodexCodeModeSetupsModule["useCodexCodeModeServices"]>[0] = {},
) {
  codeModeSetups.useCodexCodeModeServices(options);
  codeModeSetups.useCodexExecTool();
  codeModeSetups.useCodexWaitTool();
  if (options.toolSearch !== false) {
    codeModeSetups.useCodexToolSearchTool();
  }
  codeModeSetups.useCodexCodeModeToolExecuteHook();
  if (options.mode === "code-mode-only" || options.isDeferredTool) {
    codeModeSetups.useCodexCodeModePrepareMessagesHook();
  }
}

async function createScope(options: {
  readonly parent?: InstanceType<DiModule["Scope"]>;
  readonly codeMode?: false | Parameters<CodexCodeModeSetupsModule["useCodexCodeModeServices"]>[0];
  readonly register?: (service: InstanceType<ToolCallModule["ToolCallService"]>) => void;
} = {}) {
  const root = options.parent?.createChild() ?? di.Scope.createRoot({ id: "codex-code-mode-e2e" });
  if (!options.parent) root.provide(executorManager.ExecutorManager);
  const [fsModule, fsNode, identityModule] = await Promise.all([
    harness.load<typeof import("../../packages/fs/src/index.ts")>("/packages/fs/src/index.ts"),
    harness.load<typeof import("../../packages/fs-node/src/index.ts")>("/packages/fs-node/src/index.ts"),
    harness.load<typeof import("../../packages/harness-identity/src/index.ts")>("/packages/harness-identity/src/index.ts"),
  ]);
  root.provideAll([
    di.createDescriptor(sqlite.SqliteService, { path: ":memory:" }),
    identityModule.HarnessIdentityService,
    fsNode.NodeFsService,
    fsModule.FsService,
    linkedTree.LinkedTree,
    sessionExecutor.SessionExecutorService,
    contextModule.Context,
    modelProvider.ModelProviderManager,
    modelSelection.ModelSelectionService,
    contextSize.ContextSizeService,
    compactionModule.PiCompactionService,
    toolCallModule.ToolCallService,
    agentLoop.AgentLoop,
  ]);
  await root.ready();
  root
    .get(modelSelection.ModelSelectionService)
    .select(brandModule.brand("mock-model"));
  const providerScope = root
    .get(modelProvider.ModelProviderManager)
    .createProviderScope(brandModule.brand("mock"));
  providerScope.provide(
    modelProvider.ModelProvider,
    di.createDescriptor(mockLlm.ScriptedMockLlmProvider, {
      providerId: brandModule.brand("mock"),
      models: [{ id: brandModule.brand("mock-model"), name: "Mock", provider: brandModule.brand("mock") }],
    }),
  );
  root.setup(() => {
    toolCallSetups.useToolCallDeclarationsHook();
    toolCallSetups.useToolCallBatchDedupHook();
    toolCallSetups.useToolCallExecuteHook();
    toolCallSetups.useToolCallCompaction();
    if (options.codeMode !== false) setupCodeMode(options.codeMode);
    options.register?.(root.get(toolCallModule.ToolCallService));
  });
  await root.ready();
  return Object.assign(root, {
    mock: providerScope.get(modelProvider.ModelProvider) as InstanceType<
      MockLlmModule["ScriptedMockLlmProvider"]
    >,
  });
}

async function createExecutor(
  scope: InstanceType<DiModule["Scope"]>,
  options: {
    cwd?: string;
    onExec?: () => void;
    onResult?: (route: string, text: string) => void | Promise<void>;
  } = {},
) {
  const [stdio, packages, packageSetups, transport, rpc, codexTools] = await Promise.all([
    harness.load<typeof import("../../packages/executor-stdio/src/index.ts")>("/packages/executor-stdio/src/index.ts"),
    harness.load<typeof import("../../packages/remote-package/src/index.ts")>("/packages/remote-package/src/index.ts"),
    harness.load<typeof import("../../packages/remote-package/src/setups.ts")>("/packages/remote-package/src/setups.ts"),
    harness.load<typeof import("../../packages/transport/src/index.ts")>("/packages/transport/src/index.ts"),
    harness.load<typeof import("../../packages/rpc/src/index.ts")>("/packages/rpc/src/index.ts"),
    harness.load<typeof import("../../packages/codex-tools/src/setups.ts")>("/packages/codex-tools/src/setups.ts"),
  ]);
  scope.provideAll([
    [transport.ServerTransport, transport.RootServerTransport],
    rpc.RpcServerService,
    packages.RemotePackageService,
  ]);
  scope.setup(packageSetups.useRemotePackageHandlers);
  await scope.ready();
  const descriptor = { id: "@harness/codex-coding-agent/executor", revision: "test" };
  scope.get(packages.RemotePackageService).register({
    ...descriptor,
    entry: fileURLToPath(new URL("../../packages/codex-coding-agent/src/executor/index.ts", import.meta.url)),
  });
  const executors = scope.get(executorManager.ExecutorManager);
  const workerId = brandModule.brand<RemoteExecutorId>("codex");
  const entry = new URL("../../packages/executor-stdio/src/index.ts", import.meta.url).href;
  executors.register(stdio.createStdioExecutor({
    executorId: workerId,
    command: process.execPath,
    cwd: options.cwd,
    args: ["--input-type=module", "-e", `import { serveExecutorStdio } from ${JSON.stringify(entry)}; await serveExecutorStdio();`],
    env: { CODEX_EXECUTOR_TEST: "from-worker" },
    reverseServerTransport: scope.get(transport.ServerTransport),
  }));
  await executors.load(workerId, descriptor);
  return async (parent: InstanceType<DiModule["Scope"]>) => {
    const worker = await parent.get(sessionExecutor.SessionExecutorService).attach(workerId);
    const { onExec, onResult } = options;
    if (onExec || onResult) {
      const client = worker.get(transport.TransportClient);
      const call = client.call.bind(client);
      client.call = async (route, input) => {
        if (route === "rpc:codex-code-mode.exec") onExec?.();
        const result = await call(route, input);
        if (typeof result === "string") await onResult?.(route, result);
        return result;
      };
      const stream = client.stream.bind(client);
      client.stream = async function* (route, input) {
        for await (const chunk of stream(route, input)) {
          await onResult?.(route, typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk));
          yield chunk;
        }
      };
    }
    worker.setup(() => {
      di.useServices([codexToolsModule.CodexWorkspaceTools]);
      codexTools.useExecCommandTool();
      codexTools.useWriteStdinTool();
      codexTools.useApplyPatchTool();
      codexTools.useViewImageTool();
      setupCodeMode({
        mode: "code-mode-only",
        isDeferredTool: (tool) => tool.name.startsWith("mcp__"),
      });
    });
    await worker.ready();
    return worker;
  };
}

function toolRunner(scope: InstanceType<DiModule["Scope"]>) {
  const tools = scope.get(toolCallModule.ToolCallService);
  return async (id: string, name: string, args: string) => {
    const [result] = await tools.execute([llm.ToolCallBlock.create({ id: brandModule.brand<ToolCallId>(id), name, arguments: args })]);
    const text = llm.extractText(result!.content);
    expect(result!.isError, text).toBe(false);
    return text;
  };
}

describe("codex-code-mode e2e", () => {
  it("runs exec with nested tool calls, CodexCodeModeToolCaller, and store/load across turns", async () => {
    const callers: unknown[] = [];
    const scope = await createScope({
      register(tools) {
        tools.useTool(
          toolCallModule.functionTool({
            name: "echo",
            description: "Echo input value",
            parameters: z.object({ value: z.string() }),
            execute: (input, ctx) => {
              callers.push(ctx.caller);
              return [llm.TextBlock.create({ text: `echo:${input.value}` })];
            },
          }),
        );
      },
    });

    try {
      const ctx = scope.get(contextModule.Context);
      const loop = scope.get(agentLoop.AgentLoop);

      scope.mock.enqueue(
        {
          toolCalls: [
            {
              id: "call_exec_1",
              name: "exec",
              arguments: [
                'const res = await tools.echo({ value: "hello" });',
                'store("saved", res);',
                "text(res);",
              ].join("\n"),
            },
          ],
        },
        {
          toolCalls: [
            {
              id: "call_exec_2",
              name: "exec",
              arguments: 'text("loaded:" + load("saved"));',
            },
          ],
        },
        { text: "finished" },
      );

      ctx.pending.push(
        llm.UserMessage.create({
          content: [llm.TextBlock.create({ text: "run ptc" })],
        }),
      );
      while (loop.shouldSend()) await loop.run();

      expect(callers).toHaveLength(1);
      expect(callers[0]).toBeInstanceOf(codeModeModule.CodexCodeModeToolCaller);
      expect((callers[0] as InstanceType<CodexCodeModeModule["CodexCodeModeToolCaller"]>).parentCallId).toBe(
        "call_exec_1",
      );

      const requests = scope.mock.requests.map((entry) => entry.request);
      expect(requests).toHaveLength(3);
      const secondTurnResults = requests[1]!.messages.filter(
        (m): m is InstanceType<LlmModule["ToolResultMessage"]> => m instanceof llm.ToolResultMessage,
      );
      expect(llm.extractText(secondTurnResults[0]!.content)).toContain("echo:hello");

      const thirdTurnResults = requests[2]!.messages.filter(
        (m): m is InstanceType<LlmModule["ToolResultMessage"]> => m instanceof llm.ToolResultMessage,
      );
      expect(llm.extractText(thirdTurnResults[1]!.content)).toContain("loaded:echo:hello");
    } finally {
      await scope.dispose();
    }
  });

  it("supports yield_control() with pending ToolResultMessage and wait() completion", async () => {
    const scope = await createScope();
    try {
      const ctx = scope.get(contextModule.Context);
      const loop = scope.get(agentLoop.AgentLoop);

      scope.mock.enqueue(
        {
          toolCalls: [
            {
              id: "call_exec_yield",
              name: "exec",
              arguments: [
                'text("part1");',
                "yield_control();",
                "await new Promise((r) => setTimeout(r, 30));",
                'text("part2");',
              ].join("\n"),
            },
          ],
        },
        ({ request: req }) => {
          const yieldResult = req.messages.find(
            (m): m is InstanceType<LlmModule["ToolResultMessage"]> =>
              m instanceof llm.ToolResultMessage && m.toolCallId === "call_exec_yield",
          );
          expect(yieldResult?.pending).toBe(true);
          const yieldText = llm.extractText(yieldResult!.content);
          const match = /Script running with cell ID ([^\s]+)/.exec(yieldText);
          expect(match?.[1]).toBeTruthy();
          return {
            toolCalls: [
              {
                id: "call_wait_1",
                name: "wait",
                arguments: { cell_id: match![1]!, yield_time_ms: 2000 },
              },
            ],
          };
        },
        { text: "done" },
      );

      ctx.pending.push(
        llm.UserMessage.create({
          content: [llm.TextBlock.create({ text: "run yield" })],
        }),
      );
      const runs = [];
      while (loop.shouldSend()) runs.push(await loop.run());

      expect(runs).toHaveLength(3);
      expect(scope.mock.requests).toHaveLength(3);
      const lastReq = scope.mock.requests.at(-1)!.request;
      const waitResult = lastReq.messages.find(
        (m): m is InstanceType<LlmModule["ToolResultMessage"]> =>
          m instanceof llm.ToolResultMessage && m.toolCallId === "call_wait_1",
      );
      expect(waitResult).toBeDefined();
      expect(llm.extractText(waitResult!.content)).toContain("part2");
    } finally {
      await scope.dispose();
    }
  });

  it("forks local QuickJS subagents with a result matching the inherited outer exec call", async () => {
    const [sessions, digest, subagent, multiAgent, setups] = await Promise.all([
      harness.load<typeof import("../../packages/session-manager/src/index.ts")>("/packages/session-manager/src/index.ts"),
      harness.load<typeof import("../../packages/session-digest/src/index.ts")>("/packages/session-digest/src/index.ts"),
      harness.load<typeof import("../../packages/subagent/src/index.ts")>("/packages/subagent/src/index.ts"),
      harness.load<typeof import("../../packages/codex-multi-agent/src/index.ts")>("/packages/codex-multi-agent/src/index.ts"),
      harness.load<typeof import("../../packages/codex-multi-agent/src/setups.ts")>("/packages/codex-multi-agent/src/setups.ts"),
    ]);
    const root = di.Scope.createRoot();
    root.provideAll([
      di.createDescriptor(sqlite.SqliteService, { path: ":memory:" }),
      linkedTree.LinkedTree,
      sessions.SessionManager,
      digest.SessionDigestStore,
      modelProvider.ModelProviderManager,
    ]);
    root.setup(() => {
      di.inject(sessions.SessionManager).hooks.setup.use(({ id }, next) => {
        di.useServices([
          di.createDescriptor(digest.SessionDigestService, { id }),
          contextModule.Context,
          modelSelection.ModelSelectionService,
          agentLoop.AgentLoop,
          subagent.SubagentService,
          toolCallModule.ToolCallService,
          multiAgent.CodexMultiAgentService,
        ]);
        next();
        setups.useSpawnAgentTool();
        setups.useCodexListAgentsTool();
        setupCodeMode({ mode: "code-mode-only" });
      });
    });
    try {
      await root.ready();
      const manager = root.get(sessions.SessionManager);
      const id = await manager.create();
      const parent = manager.sessions.get(id)!.scope;
      const call = llm.ToolCallBlock.create({
        id: brandModule.brand<ToolCallId>("outer_exec"),
        name: "exec",
        arguments: [
          'await tools.spawn_agent({ task_name: "worker", message: "continue" });',
          "text(await tools.list_agents({}));",
        ].join("\n"),
      });
      parent.get(contextModule.Context).pending.push(
        llm.AssistantMessage.create({ provider: "mock", model: "mock", content: [call] }),
      );
      expect(await toolRunner(parent)(call.id, call.name, call.arguments)).toContain("/root/worker");
      const child = [...manager.sessions.values()].find((session) => session.parentId === id)!;
      const messages = child.scope.get(contextModule.Context).pending;
      expect(messages).toContainEqual(expect.objectContaining({
        content: [expect.objectContaining({ id: call.id, name: "exec" })],
      }));
      expect(messages.filter((message) => message instanceof llm.ToolResultMessage)).toEqual([
        expect.objectContaining({ toolCallId: call.id, toolName: "exec" }),
      ]);
    } finally {
      root.dispose();
    }
  });

  it("restricts local cells only while this session has mounted executors", async () => {
    const [runtime, codexTools, jobs, cwd, patch] = await Promise.all([
      harness.load<typeof import("../../packages/executor-runtime/src/index.ts")>("/packages/executor-runtime/src/index.ts"),
      harness.load<typeof import("../../packages/codex-tools/src/setups.ts")>("/packages/codex-tools/src/setups.ts"),
      harness.load<typeof import("../../packages/jobs/src/index.ts")>("/packages/jobs/src/index.ts"),
      harness.load<typeof import("../../packages/cwd/src/index.ts")>("/packages/cwd/src/index.ts"),
      harness.load<typeof import("../../packages/codex-apply-patch/src/index.ts")>("/packages/codex-apply-patch/src/index.ts"),
    ]);
    const host = di.Scope.createRoot();
    host.provide(executorManager.ExecutorManager);
    await host.ready();
    const resume = Promise.withResolvers<void>();
    const scope = await createScope({
      parent: host,
      codeMode: { mode: "code-mode-only" },
      register(tools) {
        tools.useTool(toolCallModule.functionTool({
          name: "spawn_agent",
          description: "Host tool",
          parameters: z.object({}),
          execute: () => [llm.TextBlock.create({ text: "host-result" })],
        }));
        tools.useTool(toolCallModule.functionTool({
          name: "pause",
          description: "Pause until the executor is mounted",
          parameters: z.object({}),
          async execute() {
            await resume.promise;
            return [];
          },
        }));
      },
    });
    const sibling = await createScope({ parent: host });
    try {
      scope.provideAll([jobs.JobService, cwd.CwdService, patch.CodexApplyPatchService]);
      scope.setup(() => {
        di.useServices([codexToolsModule.CodexWorkspaceTools]);
        codexTools.useExecCommandTool();
      });
      await scope.ready();
      const executors = scope.get(executorManager.ExecutorManager);
      const a = (await runtime.createExecutorRuntime()).toRegistration(brandModule.brand<RemoteExecutorId>("a"));
      const b = (await runtime.createExecutorRuntime()).toRegistration(brandModule.brand<RemoteExecutorId>("b"));
      executors.register(a);
      executors.register(b);
      await sibling.get(sessionExecutor.SessionExecutorService).attach(a.executorId);
      const runSibling = toolRunner(sibling);
      const inspect = "text(typeof tools.tool_search);";
      expect(await runSibling("restricted", "exec", inspect)).toContain("undefined");
      const execute = toolRunner(scope);
      const service = scope.get(codeModeModule.CodexCodeModeService);
      const spawn = "text(await tools.spawn_agent({}));";
      expect(service.isModelTool("spawn_agent")).toBe(false);
      expect(await execute("local", "exec", spawn)).toContain("host-result");
      const running = await execute("start", "exec", [
        "yield_control();",
        "await tools.pause({});",
        `try { ${spawn} } catch (e) { text(e.message); }`,
      ].join("\n"));
      const cell_id = /cell ID (\S+)/.exec(running)?.[1];
      expect(cell_id, running).toBeDefined();

      const first = await scope.get(sessionExecutor.SessionExecutorService).attach(a.executorId);
      first.setup(() => {
        di.useServices([codexToolsModule.CodexWorkspaceTools]);
        codexTools.useWriteStdinTool();
      });
      await first.ready();
      await scope.get(sessionExecutor.SessionExecutorService).attach(b.executorId);
      resume.resolve();
      expect(await execute("resume", "wait", JSON.stringify({ cell_id }))).toContain("spawn_agent' is unavailable");
      expect(service.isModelTool("spawn_agent")).toBe(true);
      expect(service.isModelTool("exec_command")).toBe(false);
      expect(service.renderExecDescription()).not.toContain("spawn_agent");
      expect(await execute("direct", "spawn_agent", "{}")).toContain("host-result");
      const workspace = await execute("workspace", "exec", [
        "text([Object.keys(tools), ALL_TOOLS.map((tool) => tool.name)]);",
        'text(await tools.exec_command({ cmd: "echo local-shell", login: false }));',
      ].join("\n"));
      expect(workspace).toContain('[["exec_command"],["exec_command"]]');
      expect(workspace).toContain("local-shell");

      scope.get(sessionExecutor.SessionExecutorService).detach(a.executorId);
      expect(await execute("mixed", "exec", "text(typeof tools.spawn_agent);")).toContain("undefined");
      scope.get(sessionExecutor.SessionExecutorService).detach(b.executorId);
      expect(service.isModelTool("spawn_agent")).toBe(false);
      expect(await execute("restored", "exec", spawn)).toContain("host-result");
      sibling.get(sessionExecutor.SessionExecutorService).detach(a.executorId);
      expect(await runSibling("restored", "exec", inspect)).toContain("function");
    } finally {
      resume.resolve();
      sibling.dispose();
      scope.dispose();
      host.dispose();
    }
  });

  it("resumes multiple W cells locally and keeps host tools at the model boundary", { timeout: 30_000 }, async () => {
    const received: { route: string; text: string }[] = [];
    const scope = await createScope({
      codeMode: false,
      register(tools) {
        for (const name of ["spawn_agent", "mcp__calendar"]) {
          tools.useTool(toolCallModule.functionTool({
            name,
            description: name,
            parameters: z.object({}),
            execute: () => [llm.TextBlock.create({ text: "host-result" })],
          }));
        }
      },
    });
    const artifacts = new URL("../../temp/artifacts/", import.meta.url);
    await mkdir(artifacts, { recursive: true });
    const cwd = await mkdtemp(fileURLToPath(new URL("ptc-", artifacts)));
    try {
      const attach = await createExecutor(scope, {
        cwd,
        onResult(route, text) { received.push({ route, text }); },
      });
      await attach(scope);
      const execute = toolRunner(scope);
      const visibility = await execute(
        "visibility",
        "exec",
        "text([Object.keys(tools).sort(), ALL_TOOLS.map((tool) => tool.name).sort()]);",
      );
      const workspace = ["apply_patch", "exec_command", "write_stdin"];
      expect(visibility).toContain(JSON.stringify([workspace, workspace]));
      const loop = scope.get(agentLoop.AgentLoop);
      scope.mock.enqueue(
        ({ request }) => {
          const names = request.messages
            .filter((msg) => msg instanceof llmToolUpdate.AddToolMessage)
            .map((msg) => msg.tool.name);
          expect(names).toContain("spawn_agent");
          expect(names).toContain("tool_search");
          expect(names).toContain("exec");
          expect(names).not.toContain("exec_command");
          expect(names).not.toContain("mcp__calendar");
          return { toolCalls: [{ id: "search", name: "tool_search", arguments: { query: "calendar" } }] };
        },
        ({ request }) => {
          expect(request.messages.some((msg) =>
            msg instanceof llmToolUpdate.AddToolMessage && msg.tool.name === "mcp__calendar"
          )).toBe(true);
          return { toolCalls: [{ id: "host", name: "spawn_agent", arguments: {} }] };
        },
        { text: "done" },
      );
      scope.get(contextModule.Context).pending.push(
        llm.UserMessage.create({
          content: [llm.TextBlock.create({ text: "Call the host tool directly" })],
        }),
      );
      while (loop.shouldSend()) await loop.run();
      const hostResult = scope.mock.requests.at(-1)!.request.messages.find(
        (message) => message instanceof llm.ToolResultMessage && message.toolCallId === "host",
      ) as InstanceType<LlmModule["ToolResultMessage"]>;
      expect(llm.extractText(hostResult.content)).toContain("host-result");
      const cells: string[] = [];
      for (const index of [0, 1]) {
        const output = await execute(`exec_${index}`, "exec", [
          "yield_control();",
          `const result = await tools.exec_command({ cmd: 'printf "private:$CODEX_EXECUTOR_TEST-${index}"', login: false });`,
          `const value = result.split("Output:\\n").at(-1).trim();`,
          `await tools.apply_patch({ patch: "*** Begin Patch\\n*** Add File: sample-${index}\\n+" + value + "\\n*** End Patch" });`,
          `const check = await tools.exec_command({ cmd: "cat sample-${index}", login: false });`,
          `text("finished-${index}:" + check.includes("private:from-worker-${index}"));`,
        ].join("\n"));
        const cellId = /Script running with cell ID (\S+)/.exec(output)?.[1];
        expect(cellId, output).toBeTruthy();
        cells.push(cellId!);
      }
      expect(cells[0]).not.toBe(cells[1]);
      for (const index of [1, 0]) {
        const output = await execute(
          `wait_${index}`, "wait", JSON.stringify({ cell_id: cells[index], yield_time_ms: 2000 }),
        );
        expect(output).toContain(`finished-${index}:true`);
        expect(output).not.toContain(`finished-${1 - index}`);
        expect(output).not.toContain("private:");
        const file = await readFile(join(cwd, `sample-${index}`), "utf8");
        expect(file).toContain(`private:from-worker-${index}`);
      }
      expect(received.some(({ text }) => text.includes("private:"))).toBe(false);
      expect(received.filter(({ text }) => text.includes("finished-0:true"))).toEqual([
        expect.objectContaining({ route: "rpc:codex-code-mode.wait" }),
      ]);
    } finally {
      await scope.dispose();
      await rm(cwd, { recursive: true, force: true });
    }
  });

  it("returns W exec and wait results through RPC after early release and streams notifications across yield", { timeout: 30_000 }, async () => {
    const scope = await createScope({ codeMode: false });
    const firstResult = Promise.withResolvers<string>();
    let released = false;
    try {
      const attach = await createExecutor(scope, {
        onExec() {
          if (released) return;
          released = scope.get(toolCallModule.ToolCallService).release(brandModule.brand<ToolCallId>("early_exec"));
        },
        async onResult(route, text) {
          if (route === "rpc:codex-code-mode.exec") firstResult.resolve(text);
          // Force the first notification to arrive after the RPC response.
          if (route.startsWith("stream:") && text.includes("before-terminal")) {
            await firstResult.promise;
            await new Promise((resolve) => setImmediate(resolve));
          }
        },
      });
      await attach(scope);
      const execute = toolRunner(scope);
      const resultFor = (request: import("../../packages/mock-llm/src/index.ts").MockContext["request"], id: string) =>
        request.messages.find((message): message is InstanceType<LlmModule["ToolResultMessage"]> =>
          message instanceof llm.ToolResultMessage && message.toolCallId === id &&
          llm.extractText(message.content).startsWith("Script ")
        );
      let cellId: string;
      scope.mock.enqueue(
        { toolCalls: [{
          id: "early_exec",
          name: "exec",
          arguments: [
            '// @exec: {"yield_time_ms": 60000}',
            'notify("before-terminal");',
            'while (!load("phase-one")) await new Promise((resolve) => setTimeout(resolve, 1));',
            'text("yield-output");',
            'yield_control();',
            'while (!load("phase-two")) await new Promise((resolve) => setTimeout(resolve, 1));',
            'notify("after-yield");',
            'text("remaining-output");',
          ].join("\n"),
        }] },
        async ({ request }) => {
          const result = resultFor(request, "early_exec");
          expect(result?.pending).toBe(true);
          const text = llm.extractText(result!.content);
          cellId = /Script running with cell ID (\S+)/.exec(text)![1]!;
          expect(cellId).toBeTruthy();
          expect(await firstResult.promise).toContain(cellId);
          const notification = request.messages.find((message) =>
            message instanceof llm.ToolResultMessage && llm.extractText(message.content) === "before-terminal"
          );
          expect(notification).toBeDefined();
          expect(request.messages.indexOf(notification!)).toBeLessThan(request.messages.indexOf(result!));
          await execute("open_phase_one", "exec", 'store("phase-one", true);');
          return { toolCalls: [{ id: "yield_wait", name: "wait", arguments: { cell_id: cellId, yield_time_ms: 30_000 } }] };
        },
        async ({ request }) => {
          const text = llm.extractText(resultFor(request, "yield_wait")!.content);
          expect(text).toContain(`Script running with cell ID ${cellId}`);
          expect(text).toContain("yield-output");
          expect(text).not.toContain("remaining-output");
          await execute("open_phase_two", "exec", 'store("phase-two", true);');
          return { toolCalls: [{ id: "final_wait", name: "wait", arguments: { cell_id: cellId, yield_time_ms: 30_000 } }] };
        },
        ({ request }) => {
          const result = resultFor(request, "final_wait")!;
          expect(llm.extractText(result.content)).toContain("Script completed");
          expect(llm.extractText(result.content)).toContain("remaining-output");
          const index = request.messages.findIndex((message) =>
            message instanceof llm.ToolResultMessage && message.toolCallId === "early_exec" &&
            llm.extractText(message.content) === "after-yield"
          );
          expect(index).toBeGreaterThanOrEqual(0);
          expect(index).toBeLessThan(request.messages.indexOf(result));
          return { text: "done" };
        },
      );
      scope.get(contextModule.Context).pending.push(
        llm.UserMessage.create({
          content: [llm.TextBlock.create({ text: "Release then resume the W cell" })],
        }),
      );
      const loop = scope.get(agentLoop.AgentLoop);
      while (loop.shouldSend()) await loop.run();
      expect(scope.mock.requests).toHaveLength(4);
      expect(released).toBe(true);
    } finally {
      await scope.dispose();
    }
  });

  it("isolates W sessions while sharing direct and nested process sessions within each", { timeout: 30_000 }, async () => {
    const host = di.Scope.createRoot();
    host.provide(executorManager.ExecutorManager);
    await host.ready();
    const scope = await createScope({ codeMode: false, parent: host });
    const sibling = await createScope({ codeMode: false, parent: host });
    try {
      const attach = await createExecutor(scope);
      const worker = await attach(scope);
      await attach(sibling);
      const first = toolRunner(scope);
      const second = toolRunner(sibling);
      await first("one", "exec", 'store("key", "first");');
      const output = await second("two", "exec", 'text(load("key")); store("key", "second");');
      expect(output).toContain("undefined");
      expect(await first("read", "exec", 'text(load("key"))')).toContain("first");
      const command = JSON.stringify({ cmd: 'read line; echo "reply:$line"', login: false, yield_time_ms: 250 });
      const [a, b] = await Promise.all([
        first("shell", "exec_command", command),
        second("shell", "exec", `text(await tools.exec_command(${command}));`),
      ]);
      const firstSession = /Process running with session ID (\d+)/.exec(a)?.[1];
      const secondSession = /Process running with session ID (\d+)/.exec(b)?.[1];
      expect(firstSession, a).toBeDefined();
      expect(secondSession, b).toBe(firstSession);
      const running = await first("block", "exec", [
        'store("key", "cancelled");',
        'yield_control();',
        'await tools.exec_command({ cmd: "read line", login: false, yield_time_ms: 30000 });',
      ].join("\n"));
      const cellId = /Script running with cell ID (\S+)/.exec(running)?.[1];
      expect(cellId, running).toBeDefined();
      const terminated = await first("stop", "wait", JSON.stringify({ cell_id: cellId, terminate: true }));
      expect(terminated).toContain("Script terminated");
      const firstReply = await first("reply", "exec", [
        `text(await tools.write_stdin({ session_id: ${firstSession}, chars: "first\\n", yield_time_ms: 2000 }));`,
        'text("key:" + load("key"));',
      ].join("\n"));
      expect(firstReply).toContain("reply:first");
      expect(firstReply).toContain("key:first");
      await worker.dispose();
      const reply = await second("reply", "write_stdin", JSON.stringify({
        session_id: Number(secondSession), chars: "second\n", yield_time_ms: 2000,
      }));
      expect(reply).toContain("reply:second");
      expect(await second("read", "exec", 'text("key:" + load("key"));')).toContain("key:second");
    } finally {
      await sibling.dispose();
      await scope.dispose();
      host.dispose();
    }
  });

  it("discovers deferred tools via top-level and nested tool_search", async () => {
    const scope = await createScope({
      codeMode: {
        mode: "code-mode",
        isDeferredTool: (tool) => tool.name.startsWith("mcp__"),
      },
      register(tools) {
        tools.useTool(
          toolCallModule.functionTool({
            name: "mcp__github__create_issue",
            description: "Create a GitHub issue in a repository",
            parameters: z.object({ title: z.string() }),
            execute: ({ title }) => [llm.TextBlock.create({ text: `issue:${title}` })],
          }),
        );
        tools.useTool(
          toolCallModule.functionTool({
            name: "mcp__slack__post_message",
            description: "Post a message to a Slack channel",
            parameters: z.object({ text: z.string() }),
            execute: ({ text: msg }) => [llm.TextBlock.create({ text: `slack:${msg}` })],
          }),
        );
      },
    });

    try {
      const ctx = scope.get(contextModule.Context);
      const loop = scope.get(agentLoop.AgentLoop);

      scope.mock.enqueue(
        ({ request: req }) => {
          const addedNames = req.messages
            .filter(
              (m): m is InstanceType<LlmToolUpdateModule["AddToolMessage"]> =>
                m instanceof llmToolUpdate.AddToolMessage,
            )
            .map((m) => m.tool.name);
          expect(addedNames).toContain("tool_search");
          expect(addedNames).not.toContain("mcp__github__create_issue");
          expect(addedNames).not.toContain("mcp__slack__post_message");
          return {
            toolCalls: [
              {
                id: "call_search_top",
                name: "tool_search",
                arguments: { query: "github issue" },
              },
            ],
          };
        },
        ({ request: req }) => {
          const addedNames = req.messages
            .filter(
              (m): m is InstanceType<LlmToolUpdateModule["AddToolMessage"]> =>
                m instanceof llmToolUpdate.AddToolMessage,
            )
            .map((m) => m.tool.name);
          expect(addedNames).toContain("mcp__github__create_issue");
          expect(addedNames).not.toContain("mcp__slack__post_message");
          return {
            toolCalls: [
              {
                id: "call_exec_search",
                name: "exec",
                arguments:
                  'const res = await tools.tool_search({ query: "slack message" }); text(res);',
              },
            ],
          };
        },
        { text: "all searched" },
      );

      ctx.pending.push(
        llm.UserMessage.create({
          content: [llm.TextBlock.create({ text: "search tools" })],
        }),
      );
      const runs = [];
      while (loop.shouldSend()) runs.push(await loop.run());

      expect(runs).toHaveLength(3);
      expect(scope.mock.requests).toHaveLength(3);
      const lastReq = scope.mock.requests.at(-1)!.request;
      const execSearchResult = lastReq.messages.find(
        (m): m is InstanceType<LlmModule["ToolResultMessage"]> =>
          m instanceof llm.ToolResultMessage && m.toolCallId === "call_exec_search",
      );
      expect(llm.extractText(execSearchResult!.content)).toContain("mcp__slack__post_message");
    } finally {
      await scope.dispose();
    }
  });

  it("projects extra pending ToolResultMessages to <system-reminder> for non-async providers", () => {
    const call = llm.ToolCallBlock.create({ id: brandModule.brand<ToolCallId>("c1"), name: "exec", arguments: "" });
    const req = {
      messages: [
        llm.AssistantMessage.create({ content: [call] }),
        llm.ToolResultMessage.create({
          toolCallId: brandModule.brand<ToolCallId>("c1"),
          toolName: "exec",
          content: [llm.TextBlock.create({ text: "step 1" })],
          pending: true,
        }),
        llm.ToolResultMessage.create({
          toolCallId: brandModule.brand<ToolCallId>("c1"),
          toolName: "exec",
          content: [llm.TextBlock.create({ text: "final output" })],
        }),
      ],
    };

    const asyncProjected = llm.projectPendingToolResults(req, true);
    expect(asyncProjected.messages).toHaveLength(3);
    expect(asyncProjected.messages[1]).toBeInstanceOf(llm.ToolResultMessage);

    const nonAsyncProjected = llm.projectPendingToolResults(req, false);
    expect(nonAsyncProjected.messages).toHaveLength(3);
    expect(nonAsyncProjected.messages[1]).toBeInstanceOf(llm.ToolResultMessage);
    expect(llm.extractText((nonAsyncProjected.messages[1] as InstanceType<LlmModule["ToolResultMessage"]>).content)).toBe(
      "final output",
    );
    expect(nonAsyncProjected.messages[2]).toBeInstanceOf(llm.UserMessage);
    expect(llm.extractText((nonAsyncProjected.messages[2] as InstanceType<LlmModule["UserMessage"]>).content)).toContain(
      "<system-reminder>Tool update from exec (call_id: c1):\nstep 1</system-reminder>",
    );
  });
});
