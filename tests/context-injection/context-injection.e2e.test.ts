import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { createHarnessModules, type HarnessModules } from "../helpers/harness-modules.ts";

let harness: HarnessModules;
let modules: Record<string, any>;
let dir: string;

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
      sessionList: "/packages/session-catalog/src/index.ts",
      workspaces: "/packages/workspace-catalog/src/index.ts",
      images: "/packages/image-storage/src/index.ts",
      sqlite: "/packages/sqlite/src/index.ts",
      linkedTree: "/packages/linked-tree/src/index.ts",
      chat: "/packages/chat-session/src/index.ts",
      context: "/packages/context/src/index.ts",
      contextInjection: "/packages/context-injection/src/index.ts",
      agentLoop: "/packages/agent-loop/src/index.ts",
      mcp: "/packages/mcp/src/index.ts",
      digest: "/packages/session-digest/src/index.ts",
      status: "/packages/session-status/src/index.ts",
      acpRuntime: "/packages/acp-runtime/src/index.ts",
      subagent: "/packages/subagent/src/index.ts",
      pi: "/packages/pi-coding-agent/src/index.ts",
      codex: "/packages/codex-coding-agent/src/index.ts",
      kimi: "/packages/kimi-coding-agent/src/index.ts",
      dsh: "/packages/dsh-coding-agent/src/index.ts",
      transport: "/packages/transport/src/index.ts",
      reactivity: "/node_modules/reactivity/dist/index.js",
    }).map(async ([key, path]) => [key, await harness.load(path)] as const),
  );
  modules = Object.fromEntries(entries);
  dir = mkdtempSync(join(tmpdir(), "context-injection-"));
});

afterAll(async () => {
  await harness.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("ContextInjectionService", () => {
  it("supports SystemMessage, DeveloperMessage, scope overrides, KV-cache-safe updates, and removal", async () => {
    const {
      di,
      llm,
      providers,
      mock,
      context: contextMod,
      contextInjection,
      agentLoop,
      sqlite,
      linkedTree,
      reactivity,
    } = modules;

    const recordedRequests: any[] = [];

    class RecordingLlmProvider extends mock.ScriptedMockLlmProvider {
      override stream(request: any) {
        recordedRequests.push(request);
        return super.stream(request);
      }
    }

    const rootScope = di.createRootScope();
    rootScope.provideAll([
      di.createDescriptor(sqlite.SqliteService, { path: join(dir, "ci.db") }),
      linkedTree.LinkedTree,
      llm.LlmService,
      providers.ModelProviderManager,
      di.createDescriptor(
        (await harness.load("/packages/model-selection/src/index.ts")).ModelSelectionService,
        { provider: "rec", model: "rec-model" },
      ),
    ]);

    const providerScope = rootScope.get(providers.ModelProviderManager).create({ id: "rec" });
    providerScope.provide(
      llm.LlmProvider,
      di.createDescriptor(RecordingLlmProvider, {
        provider: "rec",
        models: [
          {
            id: "rec-model",
            name: "Recording Model",
            provider: "rec",
            contextWindow: 32_000,
            maxTokens: 4_096,
            supportsToolCalls: true,
            inputModalities: [],
          },
        ],
        handler: (ctx: any) => `reply-${ctx.callIndex + 1}`,
      }),
    );

    const sessionScope = rootScope.createChild({ id: "session" });
    sessionScope.provideAll([
      di.createDescriptor(contextMod.Context, { id: "s1" }),
      agentLoop.AgentLoop,
      contextInjection.ContextInjectionService,
    ]);

    const devText = reactivity.ref("dev-v1");
    const sysText = reactivity.ref<string | undefined>("sys-v1");
    let injection!: any;

    sessionScope.setup(() => {
      injection = di.inject(contextInjection.ContextInjectionService);
      injection.useSource(
        "sys:sec",
        () =>
          sysText.value
            ? llm.SystemMessage.create({
                sectionId: "sec",
                content: [llm.TextBlock.create({ text: sysText.value })],
              })
            : undefined,
      );
      injection.useSource(
        "dev:ctx",
        () =>
          llm.DeveloperMessage.create({
            content: [llm.TextBlock.create({ text: devText.value })],
          }),
        {
          formatUpdate: (next: any) =>
            llm.DeveloperMessage.create({
              content: [llm.TextBlock.create({ text: `UPDATED:${llm.extractText(next.content)}` })],
            }),
          formatRemoval: () =>
            llm.DeveloperMessage.create({
              content: [llm.TextBlock.create({ text: "REMOVED:dev:ctx" })],
            }),
        },
      );
    });

    const ctx = sessionScope.get(contextMod.Context);
    const loop = sessionScope.get(agentLoop.AgentLoop);

    const runUser = async (text: string) => {
      ctx.pending.push(llm.UserMessage.create({ content: [llm.TextBlock.create({ text })] }));
      await loop.run();
    };

    // Turn 1: SystemMessage projected to systemPrompt; DeveloperMessage sits before UserMessage.
    await runUser("u1");
    expect(recordedRequests[0].systemPrompt).toBe("sys-v1");
    expect(recordedRequests[0].messages).toHaveLength(2);
    expect(recordedRequests[0].messages[0]).toBeInstanceOf(llm.DeveloperMessage);
    expect(llm.extractText(recordedRequests[0].messages[0].content)).toBe("dev-v1");
    expect(llm.extractText(recordedRequests[0].messages[1].content)).toBe("u1");

    // Turn 2: Child scope overrides dev:ctx and updates sys:sec -> appended at tail, prefix intact.
    const childScope = sessionScope.createChild({ id: "override" });
    childScope.setup(() => {
      injection.useSource("dev:ctx", () =>
        llm.DeveloperMessage.create({
          content: [llm.TextBlock.create({ text: "dev-override" })],
        }),
      );
    });
    sysText.value = undefined; // SystemMessage removal
    await runUser("u2");

    expect(recordedRequests[1].systemPrompt).toBeUndefined();
    const t2Msgs = recordedRequests[1].messages.filter(
      (m: any) =>
        m instanceof llm.DeveloperMessage ||
        m instanceof llm.UserMessage ||
        m instanceof llm.AssistantMessage,
    );
    expect(llm.extractText(t2Msgs[0].content)).toBe("dev-v1");
    expect(llm.extractText(t2Msgs[1].content)).toBe("u1");
    expect(llm.extractText(t2Msgs[2].content)).toBe("reply-1");
    expect(llm.extractText(t2Msgs[3].content)).toBe("u2");
    expect(llm.extractText(t2Msgs[4].content)).toBe("dev-override");

    // Turn 3: Child scope disposed -> falls back to outer dev:ctx ("dev-v1") with outer formatUpdate.
    await childScope.dispose();
    await runUser("u3");
    const t3Msgs = recordedRequests[2].messages.filter(
      (m: any) =>
        m instanceof llm.DeveloperMessage ||
        m instanceof llm.UserMessage ||
        m instanceof llm.AssistantMessage,
    );
    expect(llm.extractText(t3Msgs.at(-1).content)).toBe("UPDATED:dev-v1");

    // Turn 4: Child-only source with formatRemoval -> disposing its scope triggers formatRemoval.
    const pluginScope = sessionScope.createChild({ id: "plugin" });
    pluginScope.setup(() => {
      injection.useSource(
        "plugin:ctx",
        () =>
          llm.DeveloperMessage.create({
            content: [llm.TextBlock.create({ text: "plugin-v1" })],
          }),
        {
          formatRemoval: () =>
            llm.DeveloperMessage.create({
              content: [llm.TextBlock.create({ text: "REMOVED:plugin:ctx" })],
            }),
        },
      );
    });
    await runUser("u4");
    expect(
      recordedRequests[3].messages.some(
        (m: any) => m instanceof llm.DeveloperMessage && llm.extractText(m.content) === "plugin-v1",
      ),
    ).toBe(true);

    await pluginScope.dispose();
    await runUser("u5");
    expect(llm.extractText(recordedRequests[4].messages.at(-1).content)).toBe("REMOVED:plugin:ctx");

    await rootScope.dispose();
  });

  it("integrates workspace.instructions across turns and forwards DeveloperMessage to ACP", async () => {
    const {
      di,
      llm,
      providers,
      mock,
      presets,
      sessions,
      sessionList,
      workspaces,
      images,
      sqlite,
      chat,
      context: contextMod,
      acpRuntime,
      transport,
    } = modules;

    const recordedRequests: any[] = [];

    class RecordingLlmProvider extends mock.ScriptedMockLlmProvider {
      override stream(request: any) {
        recordedRequests.push(request);
        return super.stream(request);
      }
    }

    class PrefixPreset extends presets.AgentPreset {
      override setup(): void {
        const ctx = di.inject(contextMod.Context);
        ctx.hooks.batch.use((messages: any[], next: any) =>
          ctx.batchCount === 0
            ? next([
                llm.SystemMessage.create({
                  sectionId: "base",
                  content: [llm.TextBlock.create({ text: "Base system prompt" })],
                }),
                ...messages,
              ])
            : next(messages),
        );
      }
    }

    const serverScope = di.createRootScope();
    serverScope.provideAll([
      di.createDescriptor(sqlite.SqliteService, { path: join(dir, "chat.db") }),
      [transport.ServerTransport, transport.RootServerTransport],
      llm.LlmService,
      providers.ModelProviderManager,
      presets.AgentPresetRegistry,
      sessions.SessionManager,
      sessionList.SessionCatalog,
      workspaces.WorkspaceCatalog,
      images.ImageStorageService,
      modules.linkedTree.LinkedTree,
      modules.mcp.McpService,
      modules.digest.SessionDigestStore,
      modules.status.SessionStatusHostService,
    ]);
    serverScope.setup(() => {
      chat.useChatSessions();
      di.inject(presets.AgentPresetRegistry).usePreset(
        PrefixPreset.create({ id: "prefix-preset", name: "Prefix Preset" }),
      );
    });

    const providerScope = serverScope.get(providers.ModelProviderManager).create({ id: "rec" });
    providerScope.provide(
      llm.LlmProvider,
      di.createDescriptor(RecordingLlmProvider, {
        provider: "rec",
        models: [
          {
            id: "rec-model",
            name: "Recording Model",
            provider: "rec",
            contextWindow: 32_000,
            maxTokens: 4_096,
            supportsToolCalls: true,
            inputModalities: [],
          },
        ],
        handler: (ctx: any) => `reply-${ctx.callIndex + 1}`,
      }),
    );

    const workspaceCatalog = serverScope.get(workspaces.WorkspaceCatalog);
    workspaceCatalog.host.items.splice(0, workspaceCatalog.host.items.length, {
      id: "ws-1",
      name: "WS 1",
      folders: [dir],
      instructions: "Initial instruction v1",
    });

    const sessionCatalog = serverScope.get(sessionList.SessionCatalog);
    sessionCatalog.host.items.splice(0, sessionCatalog.host.items.length, {
      id: "s-1",
      workspaceId: "ws-1",
      presetId: "prefix-preset",
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });

    const manager = serverScope.get(sessions.SessionManager);
    manager.open("s-1");
    const chatSession = manager.get("s-1")!.get(chat.ChatSession);

    const runTurn = async (text: string) => {
      chatSession.pending.items.push(
        llm.UserMessage.create({ content: [llm.TextBlock.create({ text })] }),
      );
      for await (const _ of chatSession.stream()) {
        // drain
      }
    };

    await runTurn("hello-1");
    expect(recordedRequests[0].systemPrompt).toBe("Base system prompt");
    expect(llm.extractText(recordedRequests[0].messages[0].content)).toBe(
      "Workspace instructions:\nInitial instruction v1",
    );

    workspaceCatalog.host.items.splice(0, 1, {
      id: "ws-1",
      name: "WS 1",
      folders: [dir],
      instructions: "Updated instruction v2",
    });
    await runTurn("hello-2");
    const turn2Msgs = recordedRequests[1].messages.filter(
      (m: any) =>
        m instanceof llm.DeveloperMessage ||
        m instanceof llm.UserMessage ||
        m instanceof llm.AssistantMessage,
    );
    expect(llm.extractText(turn2Msgs[0].content)).toBe(
      "Workspace instructions:\nInitial instruction v1",
    );
    expect(llm.extractText(turn2Msgs.at(-1).content)).toContain("Updated instruction v2");

    workspaceCatalog.host.items.splice(0, 1, {
      id: "ws-1",
      name: "WS 1",
      folders: [dir],
      instructions: "",
    });
    await runTurn("hello-3");
    expect(llm.extractText(recordedRequests[2].messages.at(-1).content)).toContain("no longer apply");

    const acpBlocks = acpRuntime.extractPromptBlocks(
      [
        llm.DeveloperMessage.create({
          content: [llm.TextBlock.create({ text: "Workspace instructions:\nUse TS" })],
        }),
        llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "hi" })] }),
      ],
      false,
    );
    expect(acpBlocks).toEqual([
      { type: "text", text: "<instructions>\nWorkspace instructions:\nUse TS\n</instructions>" },
      { type: "text", text: "hi" },
    ]);

    await serverScope.dispose();
  });

  it.each([
    { presetId: "pi-coding-agent", register: (m: any) => m.pi.usePiCodingAgentPreset() },
    { presetId: "codex", register: (m: any) => m.codex.useCodexCodingAgentPreset() },
    { presetId: "kimi-coding-agent", register: (m: any) => m.kimi.useKimiCodingAgentPreset() },
    { presetId: "dsh", register: (m: any) => m.dsh.useDshCodingAgentPreset() },
  ])(
    "handles workspace.instructions lifecycle (seed -> unchanged -> update -> clear -> empty -> add -> compaction) for $presetId",
    async ({ presetId, register }) => {
      const {
        di,
        llm,
        providers,
        mock,
        presets,
        sessions,
        sessionList,
        workspaces,
        images,
        sqlite,
        chat,
        transport,
      } = modules;

      const wsDir = join(dir, `ws-${presetId}`);
      mkdirSync(wsDir, { recursive: true });

      const recordedRequests: any[] = [];
      class RecordingLlmProvider extends mock.ScriptedMockLlmProvider {
        override stream(request: any) {
          recordedRequests.push(request);
          return super.stream(request);
        }
      }

      const serverScope = di.createRootScope();
      serverScope.provideAll([
        di.createDescriptor(sqlite.SqliteService, { path: join(dir, `${presetId}.db`) }),
        [transport.ServerTransport, transport.RootServerTransport],
        llm.LlmService,
        providers.ModelProviderManager,
        presets.AgentPresetRegistry,
        sessions.SessionManager,
        sessionList.SessionCatalog,
        workspaces.WorkspaceCatalog,
        images.ImageStorageService,
        modules.linkedTree.LinkedTree,
        modules.mcp.McpService,
        modules.digest.SessionDigestStore,
        modules.status.SessionStatusHostService,
      ]);
      serverScope.setup(() => {
        chat.useChatSessions();
        di.inject(sessions.SessionManager).useSessionSetup(() => {
          di.useServices([modules.subagent.SubagentService]);
        });
        register(modules);
      });

      const providerScope = serverScope.get(providers.ModelProviderManager).create({ id: "rec" });
      providerScope.provide(
        llm.LlmProvider,
        di.createDescriptor(RecordingLlmProvider, {
          provider: "rec",
          models: [
            {
              id: "rec-model",
              name: "Recording Model",
              provider: "rec",
              contextWindow: 32_000,
              maxTokens: 4_096,
              supportsToolCalls: true,
              inputModalities: [],
            },
          ],
          handler: (ctx: any) => `reply-${ctx.callIndex + 1}`,
        }),
      );

      const wsCatalog = serverScope.get(workspaces.WorkspaceCatalog);
      wsCatalog.host.items.splice(0, wsCatalog.host.items.length, {
        id: "ws-1",
        name: "WS 1",
        folders: [wsDir],
        instructions: "Rule v1",
      });
      serverScope.get(sessionList.SessionCatalog).host.items.splice(0, 1, {
        id: "s-1",
        workspaceId: "ws-1",
        presetId,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });

      const manager = serverScope.get(sessions.SessionManager);
      manager.open("s-1");
      const chatSession = manager.get("s-1")!.get(chat.ChatSession);

      const runTurn = async (text: string) => {
        chatSession.pending.items.push(
          llm.UserMessage.create({ content: [llm.TextBlock.create({ text })] }),
        );
        for await (const _ of chatSession.stream()) {
          // drain
        }
      };

      const devTexts = (req: any) =>
        req.messages
          .filter((m: any) => m instanceof llm.DeveloperMessage)
          .map((m: any) => llm.extractText(m.content));

      // 1. Initial non-empty instructions
      await runTurn("u1");
      expect(recordedRequests[0].systemPrompt?.length).toBeGreaterThan(0);
      expect(devTexts(recordedRequests[0])).toEqual(["Workspace instructions:\nRule v1"]);
      const u1Idx = recordedRequests[0].messages.findIndex(
        (m: any) => m instanceof llm.UserMessage && llm.extractText(m.content) === "u1",
      );
      const dev1Idx = recordedRequests[0].messages.findIndex(
        (m: any) => m instanceof llm.DeveloperMessage,
      );
      expect(dev1Idx).toBeGreaterThanOrEqual(0);
      expect(dev1Idx).toBeLessThan(u1Idx);

      // 2. Unchanged -> no extra DeveloperMessage, exact prefix preserved
      await runTurn("u2");
      expect(devTexts(recordedRequests[1])).toEqual(["Workspace instructions:\nRule v1"]);
      for (let i = 0; i < recordedRequests[0].messages.length; i++) {
        expect(llm.Message.serialize(recordedRequests[1].messages[i])).toEqual(
          llm.Message.serialize(recordedRequests[0].messages[i]),
        );
      }

      // 3. Updated mid-session -> appended at tail, prefix preserved
      wsCatalog.host.items.splice(0, 1, {
        id: "ws-1",
        name: "WS 1",
        folders: [wsDir],
        instructions: "Rule v2",
      });
      await runTurn("u3");
      const d3 = devTexts(recordedRequests[2]);
      expect(d3).toHaveLength(2);
      expect(d3[0]).toBe("Workspace instructions:\nRule v1");
      expect(d3[1]).toContain("Rule v2");
      expect(recordedRequests[2].messages.at(-1)).toBeInstanceOf(llm.DeveloperMessage);
      for (let i = 0; i < recordedRequests[1].messages.length; i++) {
        expect(llm.Message.serialize(recordedRequests[2].messages[i])).toEqual(
          llm.Message.serialize(recordedRequests[1].messages[i]),
        );
      }

      // 4. Cleared -> removal notice appended at tail
      wsCatalog.host.items.splice(0, 1, {
        id: "ws-1",
        name: "WS 1",
        folders: [wsDir],
        instructions: "",
      });
      await runTurn("u4");
      const d4 = devTexts(recordedRequests[3]);
      expect(d4).toHaveLength(3);
      expect(d4[2]).toContain("no longer apply");

      // 5. Still empty -> no extra DeveloperMessage
      await runTurn("u5");
      expect(devTexts(recordedRequests[4])).toHaveLength(3);

      // 6. Re-added from empty -> new DeveloperMessage appended at tail
      wsCatalog.host.items.splice(0, 1, {
        id: "ws-1",
        name: "WS 1",
        folders: [wsDir],
        instructions: "Rule v3",
      });
      await runTurn("u6");
      const d6 = devTexts(recordedRequests[5]);
      expect(d6).toHaveLength(4);
      expect(d6[3]).toBe("Workspace instructions:\nRule v3");

      // 7. Compaction hides earlier messages -> ContextInjectionService re-injects Rule v3
      const loop = manager.get("s-1")!.get(modules.agentLoop.AgentLoop);
      const compactScope = modules.reactivity.effectScope();
      compactScope.run(() => {
        loop.hooks.transformContext.use(async (input: any, next: any) => {
          const payload = await next(input);
          return {
            ...payload,
            messages: payload.messages.filter((m: any) => !(m instanceof llm.DeveloperMessage)),
          };
        });
      });
      await runTurn("u7");
      compactScope.stop();
      expect(devTexts(recordedRequests[6]).at(-1)).toBe("Workspace instructions:\nRule v3");

      await serverScope.dispose();
    },
  );

  it("handles codex AGENTS.md lifecycle (first -> replacement -> removal)", async () => {
    const {
      di,
      llm,
      providers,
      mock,
      presets,
      sessions,
      sessionList,
      workspaces,
      images,
      sqlite,
      chat,
      codex,
      transport,
    } = modules;

    const wsDir = join(dir, "ws-codex-agents");
    mkdirSync(wsDir, { recursive: true });
    const agentsFile = join(wsDir, "AGENTS.md");
    writeFileSync(agentsFile, "Codex rule v1\n");

    const recordedRequests: any[] = [];
    class RecordingLlmProvider extends mock.ScriptedMockLlmProvider {
      override stream(request: any) {
        recordedRequests.push(request);
        return super.stream(request);
      }
    }

    const serverScope = di.createRootScope();
    serverScope.provideAll([
      di.createDescriptor(sqlite.SqliteService, { path: join(dir, "codex-agents.db") }),
      [transport.ServerTransport, transport.RootServerTransport],
      llm.LlmService,
      providers.ModelProviderManager,
      presets.AgentPresetRegistry,
      sessions.SessionManager,
      sessionList.SessionCatalog,
      workspaces.WorkspaceCatalog,
      images.ImageStorageService,
      modules.linkedTree.LinkedTree,
      modules.mcp.McpService,
      modules.digest.SessionDigestStore,
      modules.status.SessionStatusHostService,
    ]);
    serverScope.setup(() => {
      chat.useChatSessions();
      codex.useCodexCodingAgentPreset();
    });

    const providerScope = serverScope.get(providers.ModelProviderManager).create({ id: "rec" });
    providerScope.provide(
      llm.LlmProvider,
      di.createDescriptor(RecordingLlmProvider, {
        provider: "rec",
        models: [
          {
            id: "rec-model",
            name: "Recording Model",
            provider: "rec",
            contextWindow: 32_000,
            maxTokens: 4_096,
            supportsToolCalls: true,
            inputModalities: [],
          },
        ],
        handler: () => "ok",
      }),
    );

    serverScope.get(workspaces.WorkspaceCatalog).host.items.splice(0, 1, {
      id: "ws-ca",
      name: "WS CA",
      folders: [wsDir],
      instructions: "",
    });
    serverScope.get(sessionList.SessionCatalog).host.items.splice(0, 1, {
      id: "s-ca",
      workspaceId: "ws-ca",
      presetId: "codex",
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });

    const manager = serverScope.get(sessions.SessionManager);
    manager.open("s-ca");
    const chatSession = manager.get("s-ca")!.get(chat.ChatSession);
    const runTurn = async (text: string) => {
      chatSession.pending.items.push(
        llm.UserMessage.create({ content: [llm.TextBlock.create({ text })] }),
      );
      for await (const _ of chatSession.stream()) {
        // drain
      }
    };

    const userTexts = (req: any) =>
      req.messages
        .filter((m: any) => m instanceof llm.UserMessage)
        .map((m: any) => llm.extractText(m.content));

    await runTurn("u1");
    expect(userTexts(recordedRequests[0]).some((t: string) => t.includes("Codex rule v1"))).toBe(true);

    writeFileSync(agentsFile, "Codex rule v2\n");
    await runTurn("u2");
    expect(
      userTexts(recordedRequests[1]).some(
        (t: string) => t.includes("Codex rule v2") && t.includes("replace all previously provided"),
      ),
    ).toBe(true);

    unlinkSync(agentsFile);
    await runTurn("u3");
    const lastCodexAgentsMsg = userTexts(recordedRequests[2]).at(-1)!;
    expect(lastCodexAgentsMsg).not.toContain("Codex rule v2");
    expect(
      lastCodexAgentsMsg.includes("no longer apply") ||
        lastCodexAgentsMsg.includes("replace all previously provided"),
    ).toBe(true);

    await serverScope.dispose();
  });

  it("handles ACP prompt extraction across initial, unchanged, updated, cleared, and restart turns", () => {
    const { llm, acpRuntime } = modules;

    // 1. Initial turn with instructions
    const turn1 = acpRuntime.extractPromptBlocks(
      [
        llm.DeveloperMessage.create({
          content: [llm.TextBlock.create({ text: "Workspace instructions:\nRule v1" })],
        }),
        llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "u1" })] }),
      ],
      false,
    );
    expect(turn1).toEqual([
      { type: "text", text: "<instructions>\nWorkspace instructions:\nRule v1\n</instructions>" },
      { type: "text", text: "u1" },
    ]);

    // 2. Unchanged turn (no DeveloperMessage after AssistantMessage)
    const turn2 = acpRuntime.extractPromptBlocks(
      [
        llm.DeveloperMessage.create({
          content: [llm.TextBlock.create({ text: "Workspace instructions:\nRule v1" })],
        }),
        llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "u1" })] }),
        llm.AssistantMessage.create({
          provider: "acp",
          model: "acp",
          content: [llm.TextBlock.create({ text: "a1" })],
        }),
        llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "u2" })] }),
      ],
      false,
    );
    expect(turn2).toEqual([{ type: "text", text: "u2" }]);

    // 3. Updated instructions (DeveloperMessage appended after AssistantMessage)
    const turn3 = acpRuntime.extractPromptBlocks(
      [
        llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "u2" })] }),
        llm.AssistantMessage.create({
          provider: "acp",
          model: "acp",
          content: [llm.TextBlock.create({ text: "a2" })],
        }),
        llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "u3" })] }),
        llm.DeveloperMessage.create({
          content: [llm.TextBlock.create({ text: "Updated workspace context:\nRule v2" })],
        }),
      ],
      false,
    );
    expect(turn3).toEqual([
      { type: "text", text: "<instructions>\nUpdated workspace context:\nRule v2\n</instructions>" },
      { type: "text", text: "u3" },
    ]);

    // 4. Restart / includeHistory = true replays prior context + latest trailing instruction
    const turn4 = acpRuntime.extractPromptBlocks(
      [
        llm.DeveloperMessage.create({
          content: [llm.TextBlock.create({ text: "Workspace instructions:\nRule v1" })],
        }),
        llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "u1" })] }),
        llm.AssistantMessage.create({
          provider: "acp",
          model: "acp",
          content: [llm.TextBlock.create({ text: "a1" })],
        }),
        llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "u4" })] }),
        llm.DeveloperMessage.create({
          content: [
            llm.TextBlock.create({
              text: "The previously provided workspace instructions and additional folders no longer apply.",
            }),
          ],
        }),
      ],
      true,
    );
    expect(turn4).toEqual([
      {
        type: "text",
        text: "<conversation_history>\nContext: Workspace instructions:\nRule v1\n\nUser: u1\n\nAssistant: a1\n</conversation_history>",
      },
      {
        type: "text",
        text: "<instructions>\nThe previously provided workspace instructions and additional folders no longer apply.\n</instructions>",
      },
      { type: "text", text: "u4" },
    ]);
  });
});
