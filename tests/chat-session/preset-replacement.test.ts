import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { createHarnessModules, type HarnessModules } from "../helpers/harness-modules.ts";

type Di = typeof import("../../packages/di/src/index.ts");
type Llm = typeof import("../../packages/llm/src/index.ts");
type Presets = typeof import("../../packages/agent-preset/src/index.ts");
type Providers = typeof import("../../packages/model-provider/src/index.ts");
type Sessions = typeof import("../../packages/session-manager/src/index.ts");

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
      workspaces: "/packages/workspace-catalog/src/index.ts",
      images: "/packages/image-storage/src/index.ts",
      sqlite: "/packages/sqlite/src/index.ts",
      linkedTree: "/packages/linked-tree/src/index.ts",
      presetSetups: "/packages/agent-preset/src/setups.ts",
      chatControl: "/packages/chat-control/src/index.ts",
      chatControlSetups: "/packages/chat-control/src/setups.ts",
      chatTranscript: "/packages/chat-transcript/src/index.ts",
      chatTranscriptSetups: "/packages/chat-transcript/src/setups.ts",
      agentLoop: "/packages/agent-loop/src/index.ts",
      agentLoopSetups: "/packages/agent-loop/src/setups.ts",
      modelSelection: "/packages/model-selection/src/index.ts",
      context: "/packages/context/src/index.ts",
      contextInjection: "/packages/context-injection/src/index.ts",
      toolCall: "/packages/tool-call/src/index.ts",
      mcp: "/packages/mcp/src/index.ts",
      digest: "/packages/session-digest/src/index.ts",
      status: "/packages/session-status/src/index.ts",
      reactivity: "/packages/llm/node_modules/reactivity/dist/index.js",
    }).map(async ([key, path]) => [key, await harness.load(path)] as const),
  );
  modules = Object.fromEntries(entries);
  dir = mkdtempSync(join(tmpdir(), "chat-preset-"));
});

afterAll(async () => {
  await harness.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("chat session presets", () => {
  it("runs the currently registered preset when a live session's setup re-runs", async () => {
    const { di, llm, providers, mock, presets, sessions, workspaces, images, sqlite } =
      modules as {
        di: Di;
        llm: Llm;
        presets: Presets;
        providers: Providers;
        sessions: Sessions;
      } & Record<string, any>;
    const scope = di.Scope.createRoot();
    scope.provideAll([
      di.createDescriptor(sqlite.SqliteService, { path: join(dir, "chat.db") }),
      modules.providers.ModelProviderManager,
      providers.ModelProviderManager,
      presets.AgentPresetRegistry,
      sessions.SessionManager,
      workspaces.WorkspaceCatalog,
      images.ImageStorageService,
      modules.linkedTree.LinkedTree,
      modules.mcp.McpService,
      modules.digest.SessionDigestStore,
      modules.status.SessionStatusHostService,
    ]);
    scope.setup(() => {
      di.inject(sessions.SessionManager).hooks.setup.use(({ id }, next) => {
        di.useServices([
          di.createDescriptor(modules.digest.SessionDigestService, { id }),
          modules.modelSelection.ModelSelectionService,
          modules.toolCall.ToolCallService,
        ]);
        next();
      });
      modules.presetSetups.useAgentPresetPrepareHook();
      di.inject(sessions.SessionManager).hooks.setup.use(({ id }, next) => {
        di.useSetup(() => {
          const sessionInfo = di.trackSetupDependency(() => di.inject(sessions.SessionManager).sessions.get(id));
          if (!sessionInfo || sessionInfo.draft) return;
          di.useServices([
            modules.context.Context,
            modules.agentLoop.AgentLoop,
            modules.chatControl.ChatControlService,
            modules.chatTranscript.ChatTranscriptService,
            modules.contextInjection.ContextInjectionService,
          ]);
          modules.agentLoopSetups.useAgentLoop();
          modules.chatControlSetups.useChatControlRunWatch();
          modules.presetSetups.useAgentPresetSetup();
        });
        next();
      });
    });
    try {
      const providerScope = scope.get(providers.ModelProviderManager).createProviderScope("mock");
      providerScope.provide(
        modules.providers.ModelProvider,
        di.createDescriptor(mock.ScriptedMockLlmProvider, {
          provider: "mock",
          models: [{ id: "mock-model", name: "Mock", provider: "mock" }],
        }),
      );
      const model = providerScope.get(modules.providers.ModelProvider) as any;
      const calls: string[] = [];
      const version = modules.reactivity.shallowRef(1);
      // A hot update re-runs the setup that registered the preset and registers a new instance.
      scope.setup(() => {
        const current = di.trackSetupDependency(() => version.value);
        di.inject(presets.AgentPresetRegistry).usePreset({ prepare() {},
          id: "probe",
          name: "Probe",
          setup: () => calls.push(`v${current}`),
        } as never);
      });

      await scope.get(sessions.SessionManager).create({ id: "s", workspaceId: "default" });
      const sessionScope = scope.get(sessions.SessionManager).sessions.get("s")?.scope!;
      const { Context } = await harness.load<typeof import("../../packages/context/src/index.ts")>(
        "/packages/context/src/index.ts",
      );
      const { sessionModelIdField } = await harness.load<
        typeof import("../../packages/model-selection/src/index.ts")
      >("/packages/model-selection/src/index.ts");
      const digest = scope.get(modules.digest.SessionDigestStore).get("s");
      digest.set(sessionModelIdField, "mock-model");
      digest.set(presets.sessionPresetField, scope.get(presets.AgentPresetRegistry).presets.get("probe" as never)!);
      const chatControlMod = await harness.load<
        typeof import("../../packages/chat-control/src/index.ts")
      >("/packages/chat-control/src/index.ts");
      const ended = sessionScope
        .get(chatControlMod.ChatControlService)
        .waitForIdle();
      sessionScope.get(Context).pending.push(
        llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "hi" })] }),
      );
      model.enqueue({ text: "ok" });
      await ended;
      expect(calls).toEqual(["v1"]);

      version.value = 2;
      expect(calls.at(-1)).toBe("v2");
    } finally {
      scope.dispose();
    }
  });

  it("keeps one context for a persisted session before its first run", async () => {
    const { di, presets, sessions, workspaces, images, sqlite } = modules as {
      di: Di;
      presets: Presets;
      sessions: Sessions;
    } & Record<string, any>;
    const scope = di.Scope.createRoot();
    scope.provideAll([
      di.createDescriptor(sqlite.SqliteService, { path: ":memory:" }),
      modules.providers.ModelProviderManager,
      
      presets.AgentPresetRegistry,
      sessions.SessionManager,
      workspaces.WorkspaceCatalog,
      images.ImageStorageService,
      modules.linkedTree.LinkedTree,
      modules.mcp.McpService,
      modules.digest.SessionDigestStore,
      modules.status.SessionStatusHostService,
    ]);
    scope.setup(() => {
      di.inject(sessions.SessionManager).hooks.setup.use(({ id }, next) => {
        di.useServices([
          di.createDescriptor(modules.digest.SessionDigestService, { id }),
          modules.modelSelection.ModelSelectionService,
          modules.toolCall.ToolCallService,
        ]);
        next();
      });
      modules.presetSetups.useAgentPresetPrepareHook();
      di.inject(sessions.SessionManager).hooks.setup.use(({ id }, next) => {
        di.useSetup(() => {
          const sessionInfo = di.trackSetupDependency(() => di.inject(sessions.SessionManager).sessions.get(id));
          if (!sessionInfo || sessionInfo.draft) return;
          di.useServices([
            modules.context.Context,
            modules.agentLoop.AgentLoop,
            modules.chatControl.ChatControlService,
            modules.contextInjection.ContextInjectionService,
          ]);
          modules.presetSetups.useAgentPresetSetup();
        });
        next();
      });
    });
    try {
      scope.setup(() => {
        di.inject(presets.AgentPresetRegistry).usePreset({ prepare() {}, id: "probe", name: "Probe", setup: () => {} } as never);
      });
      await scope.get(sessions.SessionManager).create({ id: "restored", workspaceId: "default" });
      const sessionScope = scope.get(sessions.SessionManager).sessions.get("restored")?.scope!;
      const { Context } = await harness.load<typeof import("../../packages/context/src/index.ts")>(
        "/packages/context/src/index.ts",
      );
      expect(sessionScope.get(Context)).toBe(sessionScope.get(Context));
    } finally {
      scope.dispose();
    }
  });
});
