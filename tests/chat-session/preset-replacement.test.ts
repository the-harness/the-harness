import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as reactivity from "reactivity";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import * as agentLoop from "../../packages/agent-loop/src/index.ts";
import * as agentLoopSetups from "../../packages/agent-loop/src/setups.ts";
import * as presets from "../../packages/agent-preset/src/index.ts";
import * as presetSetups from "../../packages/agent-preset/src/setups.ts";
import * as chatControl from "../../packages/chat-control/src/index.ts";
import * as chatControlSetups from "../../packages/chat-control/src/setups.ts";
import * as chatTranscript from "../../packages/chat-transcript/src/index.ts";
import * as contextInjection from "../../packages/context-injection/src/index.ts";
import * as context from "../../packages/context/src/index.ts";
import * as di from "../../packages/di/src/index.ts";
import * as images from "../../packages/image-storage/src/index.ts";
import * as linkedTree from "../../packages/linked-tree/src/index.ts";
import * as llm from "../../packages/llm/src/index.ts";
import * as mcp from "../../packages/mcp/src/index.ts";
import * as mock from "../../packages/mock-llm/src/index.ts";
import * as providers from "../../packages/model-provider/src/index.ts";
import * as modelSelection from "../../packages/model-selection/src/index.ts";
import * as digestMod from "../../packages/session-digest/src/index.ts";
import * as sessions from "../../packages/session-manager/src/index.ts";
import * as status from "../../packages/session-status/src/index.ts";
import * as sqlite from "../../packages/sqlite/src/index.ts";
import * as toolCall from "../../packages/tool-call/src/index.ts";
import * as workspaces from "../../packages/workspace-catalog/src/index.ts";
import * as modelInputModule from "../../packages/model-input/src/index.ts";

let dir: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "chat-preset-"));
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("chat session presets", () => {
  it("runs the currently registered preset when a live session's setup re-runs", async () => {
    const scope = di.Scope.createRoot();
    scope.provideAll([
      di.createDescriptor(sqlite.SqliteService, { path: join(dir, "chat.db") }),
      providers.ModelProviderManager,
      presets.AgentPresetRegistry,
      sessions.SessionManager,
      workspaces.WorkspaceCatalog,
      images.ImageStorageService,
      linkedTree.LinkedTree,
      mcp.McpService,
      digestMod.SessionDigestStore,
      status.SessionStatusHostService,
    ]);
    scope.setup(() => {
      di.inject(sessions.SessionManager).hooks.setup.use(({ id }, next) => {
        di.useServices([
          di.createDescriptor(digestMod.SessionDigestService, { id }),
          modelSelection.ModelSelectionService,
          toolCall.ToolCallService,
        ]);
        next();
      });
      presetSetups.useAgentPresetPrepareHook();
      di.inject(sessions.SessionManager).hooks.setup.use(({ id }, next) => {
        di.useSetup(() => {
          const sessionInfo = di.trackSetupDependency(() => di.inject(sessions.SessionManager).sessions.get(id));
          if (!sessionInfo || sessionInfo.draft) return;
          di.useServices([
            context.Context,
            modelInputModule.ModelInput, agentLoop.AgentLoop,
            chatControl.ChatControlService,
            chatTranscript.ChatTranscriptService,
            contextInjection.ContextInjectionService,
          ]);
          agentLoopSetups.useAgentLoop();
          chatControlSetups.useChatControlRunWatch();
          presetSetups.useAgentPresetSetup();
        });
        next();
      });
    });
    try {
      const providerScope = scope.get(providers.ModelProviderManager).createProviderScope("mock");
      providerScope.provide(
        providers.ModelProvider,
        di.createDescriptor(mock.ScriptedMockLlmProvider, {
          provider: "mock",
          models: [{ id: "mock-model", name: "Mock", provider: "mock" }],
        }),
      );
      const model = providerScope.get(providers.ModelProvider) as any;
      const calls: string[] = [];
      const version = reactivity.shallowRef(1);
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
      const digest = scope.get(digestMod.SessionDigestStore).get("s");
      digest.set(modelSelection.sessionModelIdField, "mock-model");
      digest.set(presets.sessionPresetField, scope.get(presets.AgentPresetRegistry).presets.get("probe" as never)!);
      const ended = sessionScope
        .get(chatControl.ChatControlService)
        .waitForIdle();
      sessionScope.get(context.Context).pending.push(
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
    const scope = di.Scope.createRoot();
    scope.provideAll([
      di.createDescriptor(sqlite.SqliteService, { path: ":memory:" }),
      providers.ModelProviderManager,
      presets.AgentPresetRegistry,
      sessions.SessionManager,
      workspaces.WorkspaceCatalog,
      images.ImageStorageService,
      linkedTree.LinkedTree,
      mcp.McpService,
      digestMod.SessionDigestStore,
      status.SessionStatusHostService,
    ]);
    scope.setup(() => {
      di.inject(sessions.SessionManager).hooks.setup.use(({ id }, next) => {
        di.useServices([
          di.createDescriptor(digestMod.SessionDigestService, { id }),
          modelSelection.ModelSelectionService,
          toolCall.ToolCallService,
        ]);
        next();
      });
      presetSetups.useAgentPresetPrepareHook();
      di.inject(sessions.SessionManager).hooks.setup.use(({ id }, next) => {
        di.useSetup(() => {
          const sessionInfo = di.trackSetupDependency(() => di.inject(sessions.SessionManager).sessions.get(id));
          if (!sessionInfo || sessionInfo.draft) return;
          di.useServices([
            context.Context,
            modelInputModule.ModelInput, agentLoop.AgentLoop,
            chatControl.ChatControlService,
            contextInjection.ContextInjectionService,
          ]);
          presetSetups.useAgentPresetSetup();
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
      expect(sessionScope.get(context.Context)).toBe(sessionScope.get(context.Context));
    } finally {
      scope.dispose();
    }
  });
});
