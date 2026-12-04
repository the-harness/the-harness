import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import type { Scope } from "../../packages/di/src/index.ts";
import { createHarnessModules, type HarnessModules } from "../helpers/harness-modules.ts";

type DiModule = typeof import("../../packages/di/src/index.ts");
type LlmModule = typeof import("../../packages/llm/src/index.ts");
type MockLlmModule = typeof import("../../packages/mock-llm/src/index.ts");
type SubagentModule = typeof import("../../packages/subagent/src/index.ts");
type ToolCallModule = typeof import("../../packages/tool-call/src/index.ts");

let harness: HarnessModules;
let modules: Record<string, any>;
let di: DiModule;
let llm: LlmModule;
let subagent: SubagentModule;
let toolCall: ToolCallModule;

beforeAll(async () => {
  harness = await createHarnessModules();
  const entries = await Promise.all(
    Object.entries({
      di: "/packages/di/src/index.ts",
      llm: "/packages/llm/src/index.ts",
      providers: "/packages/model-provider/src/index.ts",
      mock: "/packages/mock-llm/src/index.ts",
      presets: "/packages/agent-preset/src/index.ts",
      sessions: "/packages/session-manager/src/index.ts",
      catalog: "/packages/session-catalog/src/index.ts",
      workspaces: "/packages/workspace-catalog/src/index.ts",
      images: "/packages/image-storage/src/index.ts",
      sqlite: "/packages/sqlite/src/index.ts",
      linkedTree: "/packages/linked-tree/src/index.ts",
      chat: "/packages/chat-session/src/index.ts",
      mcp: "/packages/mcp/src/index.ts",
      digest: "/packages/session-digest/src/index.ts",
      status: "/packages/session-status/src/index.ts",
      subagent: "/packages/subagent/src/index.ts",
      subagentTool: "/packages/subagent-tool/src/index.ts",
      toolCall: "/packages/tool-call/src/index.ts",
    }).map(async ([key, path]) => [key, await harness.load(path)] as const),
  );
  modules = Object.fromEntries(entries);
  ({ di, llm, subagent, toolCall } = modules as never);
});

afterAll(async () => {
  await harness.close();
});

function createSession() {
  const { providers, mock, presets, sessions, catalog, workspaces, images, sqlite, chat } = modules;
  const root = di.createRootScope();
  root.provideAll([
    di.createDescriptor(sqlite.SqliteService, { path: ":memory:" }),
    llm.LlmService,
    providers.ModelProviderManager,
    presets.AgentPresetRegistry,
    sessions.SessionManager,
    catalog.SessionCatalog,
    workspaces.WorkspaceCatalog,
    images.ImageStorageService,
    modules.linkedTree.LinkedTree,
    modules.mcp.McpService,
    modules.digest.SessionDigestStore,
    modules.status.SessionStatusHostService,
  ]);
  root.setup(() => {
    chat.useChatSessions();
    subagent.useSubagents();
    di.inject(presets.AgentPresetRegistry).usePreset({ prepare() {},
      id: "probe",
      name: "Probe",
      setup: () => {
        toolCall.useToolCall();
        modules.subagentTool.useSubagentTool();
      },
    });
  });
  const providerScope = root.get(providers.ModelProviderManager).create({ id: "mock" });
  providerScope.provide(
    llm.LlmProvider,
    di.createDescriptor(mock.ScriptedMockLlmProvider, {
      providerId: "mock",
      models: [{ id: "mock-model", name: "Mock", provider: "mock" }],
    }),
  );
  const model = providerScope.get(llm.LlmProvider) as InstanceType<MockLlmModule["ScriptedMockLlmProvider"]>;
  const sessionCatalog = root.get(catalog.SessionCatalog);
  sessionCatalog.create({ id: "primary", workspaceId: "default", modelId: "mock-model", presetId: "probe" });
  const manager = root.get(sessions.SessionManager);
  const primary = manager.get("primary")!;
  const context = primary.get(chat.ChatSession).context;
  return { root, primary, context, mock: model, catalog: sessionCatalog, manager };
}

async function runTool(
  scope: Scope,
  name: string,
  args: Record<string, unknown>,
  signal?: AbortSignal,
) {
  const service = scope.get(toolCall.ToolCallService);
  const [result] = await service.execute(
    [
      llm.ToolCallBlock.create({
        id: `subagent-call-${Math.random().toString(36).slice(2)}`,
        name,
        arguments: JSON.stringify(args),
      }),
    ],
    signal,
  );
  return { text: llm.extractText(result!.content), isError: result!.isError === true };
}

function requestTexts(mock: InstanceType<MockLlmModule["ScriptedMockLlmProvider"]>, index: number) {
  return mock.requests[index]!.request.messages.map((message) =>
    llm.extractText((message as InstanceType<LlmModule["ContentMessage"]>).content ?? []),
  );
}

describe("agent manager", () => {
  it("runs setup for each created agent and removes disposed scopes", async () => {
    const session = createSession();
    try {
      const subagents = session.primary.get(subagent.SubagentService);
      const first = await subagents.create({ name: "one" });
      const second = await subagents.create();
      expect(second.name).toBe("agent-1");
      expect(session.manager.get(first.id)).toBeDefined();
      const meta = modules.catalog.SessionMeta.deserialize(
        session.catalog.get(first.id)?.meta,
        (await harness.load<typeof import("../../packages/variants/src/index.ts")>(
          "/packages/variants/src/index.ts",
        )).deserializeValue,
      );
      const origin = meta.get(modules.catalog.SessionOriginField);
      expect(origin).toBeInstanceOf(subagent.SubagentOrigin);
      expect(session.catalog.get(first.id)?.parentId).toBe("primary");
      await expect(subagents.create({ name: "one" })).rejects.toThrow("agent 'one' already exists");

      session.catalog.remove(first.id);
      expect(subagents.get("one")).toBeUndefined();
      expect(session.manager.get(first.id)).toBeUndefined();
      expect(subagents.get("agent-1")?.id).toBe(second.id);
      expect((await subagents.create()).name).toBe("agent-2");
    } finally {
      session.root.dispose();
    }
  });

  it("delegates to a fresh child agent and returns its reply", async () => {
    const session = createSession();
    try {
      session.mock.enqueue({ text: "sub reply" });
      const result = await runTool(session.primary, "subagent", {
        prompt: "summarize the diff",
      });
      expect(result).toEqual({ isError: false, text: "[agent-1]\nsub reply" });
      expect(session.mock.requests).toHaveLength(1);
      expect(requestTexts(session.mock, 0)).toContain("summarize the diff");
    } finally {
      session.root.dispose();
    }
  });

  it("reuses a named agent for follow-up messages and rejects forking into it", async () => {
    const session = createSession();
    try {
      session.mock.enqueue({ text: "sub reply" });
      session.mock.enqueue({ text: "follow up reply" });
      const first = await runTool(session.primary, "subagent", {
        prompt: "first",
        name: "worker",
      });
      expect(first).toEqual({ isError: false, text: "[worker]\nsub reply" });

      const followUp = await runTool(session.primary, "subagent", {
        prompt: "second",
        name: "worker",
      });
      expect(followUp).toEqual({ isError: false, text: "[worker]\nfollow up reply" });
      expect(session.mock.requests).toHaveLength(2);

      const forked = await runTool(session.primary, "subagent", {
        prompt: "third",
        name: "worker",
        fork: true,
      });
      expect(forked.isError).toBe(true);
      expect(forked.text).toContain("already exists; cannot fork into it");
    } finally {
      session.root.dispose();
    }
  });

  it("forks the caller's context into a new agent", async () => {
    const session = createSession();
    try {
      session.context.pending.push(
        llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "caller history" })] }),
      );
      session.mock.enqueue({ text: "forked reply" });
      const result = await runTool(session.primary, "subagent", {
        prompt: "continue",
        name: "forked",
        fork: true,
      });
      expect(result).toEqual({ isError: false, text: "[forked]\nforked reply" });
      expect(requestTexts(session.mock, 0)).toEqual(expect.arrayContaining(["caller history", "continue"]));
    } finally {
      session.root.dispose();
    }
  });

  it("rejects a busy named agent without adding the rejected prompt to its context", async () => {
    const session = createSession();
    const reply = Promise.withResolvers<string>();
    try {
      const worker = await session.primary.get(subagent.SubagentService).create({ name: "worker" });
      session.mock.enqueue(() => reply.promise);

      const first = runTool(session.primary, "subagent", { prompt: "accepted", name: "worker" });
      await session.mock.waitForRequest(1);
      const second = await runTool(session.primary, "subagent", {
        prompt: "rejected",
        name: "worker",
      });
      expect(second).toEqual({ isError: true, text: "agent 'worker' is already running" });
      expect(worker.chat.pending.items).toHaveLength(0);

      reply.resolve("only reply");
      await expect(first).resolves.toEqual({ isError: false, text: "[worker]\nonly reply" });
      expect(session.mock.requests).toHaveLength(1);
    } finally {
      reply.resolve("only reply");
      session.root.dispose();
    }
  });

  it("does not replay a named agent's previous reply after max_tokens", async () => {
    const session = createSession();
    try {
      session.mock.enqueue({ text: "previous reply" });
      session.mock.enqueue({ text: "incomplete reply", stopReason: "max_tokens" });
      const first = await runTool(session.primary, "subagent", { name: "worker", prompt: "first" });
      expect(first).toEqual({ isError: false, text: "[worker]\nprevious reply" });

      const second = await runTool(session.primary, "subagent", {
        name: "worker",
        prompt: "second",
      });
      expect(second).toEqual({ isError: true, text: "Model stopped after reaching max_tokens." });
      expect(session.mock.requests).toHaveLength(2);
    } finally {
      session.root.dispose();
    }
  });
});
