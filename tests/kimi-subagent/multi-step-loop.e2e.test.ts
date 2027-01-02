import { brand } from "@harness/brand";
import type { KimiSubagentId } from "@harness/kimi-subagent";
import type { ModelId, ModelProviderId } from "@harness/model";
import type { SessionId } from "@harness/session-manager/types";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";
import * as reactivity from "reactivity";
import * as agentLoop from "../../packages/agent-loop/src/index.ts";
import * as agentLoopSetups from "../../packages/agent-loop/src/setups.ts";
import * as presets from "../../packages/agent-preset/src/index.ts";
import * as chatControl from "../../packages/chat-control/src/index.ts";
import * as chatControlSetups from "../../packages/chat-control/src/setups.ts";
import * as chatTranscript from "../../packages/chat-transcript/src/index.ts";
import * as chatTranscriptSetups from "../../packages/chat-transcript/src/setups.ts";
import * as context from "../../packages/context/src/index.ts";
import * as contextSize from "../../packages/context-size/src/index.ts";
import * as cwd from "../../packages/cwd/src/index.ts";
import * as di from "../../packages/di/src/index.ts";
import * as images from "../../packages/image-storage/src/index.ts";
import * as kimiSubagent from "../../packages/kimi-subagent/src/index.ts";
import * as linkedTree from "../../packages/linked-tree/src/index.ts";
import * as llm from "../../packages/llm/src/index.ts";
import * as mock from "../../packages/mock-llm/src/index.ts";
import * as providers from "../../packages/model-provider/src/index.ts";
import * as modelSelection from "../../packages/model-selection/src/index.ts";
import * as modelSelectionSetups from "../../packages/model-selection/src/setups.ts";
import * as digest from "../../packages/session-digest/src/index.ts";
import * as sessions from "../../packages/session-manager/src/index.ts";
import * as status from "../../packages/session-status/src/index.ts";
import * as skills from "../../packages/skills/src/index.ts";
import * as sqlite from "../../packages/sqlite/src/index.ts";
import * as subagent from "../../packages/subagent/src/index.ts";
import * as subagentSetups from "../../packages/subagent/src/setups.ts";
import * as toolCall from "../../packages/tool-call/src/index.ts";
import * as toolCallSetups from "../../packages/tool-call/src/setups.ts";
import * as workspaces from "../../packages/workspace-catalog/src/index.ts";
import * as modelInputModule from "../../packages/model-input/src/index.ts";

const modules: Record<string, any> = {
  di,
  reactivity,
  llm,
  providers,
  mock,
  presets,
  workspaces,
  images,
  sqlite,
  linkedTree,
  context,
  contextSize,
  cwd,
  agentLoop,
  agentLoopSetups,
  chatControl,
  chatControlSetups,
  chatTranscript,
  chatTranscriptSetups,
  digest,
  sessions,
  status,
  modelSelection,
  modelSelectionSetups,
  skills,
  subagent,
  subagentSetups,
  toolCall,
  toolCallSetups,
  kimiSubagent,
};

async function createSubagentHarness(
  handler: (ctx: {
    readonly sessionCallIndex: number;
    toolCall(name: string, arguments_: Record<string, unknown>): void;
  }) => Promise<string>,
) {
  const {
    di,
    llm,
    providers,
    mock,
    presets,
    workspaces,
    images,
    sqlite,
    linkedTree,
    context,
    contextSize,
    cwd,
    agentLoop,
    agentLoopSetups,
    chatControl,
    chatControlSetups,
    chatTranscript,
    chatTranscriptSetups,
    digest,
    sessions,
    status,
    modelSelection,
    modelSelectionSetups,
    skills,
    subagentSetups,
    toolCall,
    toolCallSetups,
    kimiSubagent,
  } = modules;

  const root = di.Scope.createRoot();
  root.provideAll([
    di.createDescriptor(sqlite.SqliteService, { path: ":memory:" }),
    linkedTree.LinkedTree,
    providers.ModelProviderManager,
    presets.AgentPresetRegistry,
    workspaces.WorkspaceCatalog,
    images.ImageStorageService,
    sessions.SessionManager,
    digest.SessionDigestStore,
    status.SessionStatusHostService,
  ]);

  root.setup(() => {
    const manager = di.inject(sessions.SessionManager);
    manager.hooks.setup.use(({ id, scope }, next) => {
      scope.provide(
        di.Scope as any,
        di.createDescriptor(
          class extends di.Scope {
            constructor() {
              return scope as any;
            }
          } as any,
        ),
      );
      di.useServices([
        di.createDescriptor(cwd.CwdService, process.cwd()),
        di.createDescriptor(digest.SessionDigestService, { id }),
        modelSelection.ModelSelectionService,
        skills.SkillsService,
        context.Context,
        contextSize.ContextSizeService,
        toolCall.ToolCallService,
        modelInputModule.ModelInput, agentLoop.AgentLoop,
        chatControl.ChatControlService,
        chatTranscript.ChatTranscriptService,
      ]);
      modelSelectionSetups.useModelSelectionSessionSync();
      agentLoopSetups.useAgentLoop();
      chatControlSetups.useChatControlStreamChunkHook();
      chatControlSetups.useChatControlOutputHook();
      chatControlSetups.useChatControlErrorHook();
      chatControlSetups.useChatControlRunWatch();
      chatTranscriptSetups.useChatTranscriptStreamChunkHook();
      chatTranscriptSetups.useChatTranscriptOutputHook();
      toolCallSetups.useToolCallDeclarationsHook();
      toolCallSetups.useToolCallBatchDedupHook();
      toolCallSetups.useToolCallExecuteHook();
      next();
    });
    subagentSetups.useSubagentSetupHook();
    const digestStore = di.inject(digest.SessionDigestStore);
    manager.hooks.setup.use(({ id, scope }, next) => {
      const session = manager.sessions.get(id);
      if (session?.parentId === undefined) {
        di.useServices([kimiSubagent.KimiSubagentService]);
      } else {
        di.useSetup(() => {
          const parentScope = manager.sessions.get(session.parentId!)?.scope;
          const parentSubagents = parentScope?.getOptional(kimiSubagent.KimiSubagentService);
          const tools = di.inject(toolCall.ToolCallService);
          tools.useTool(
            toolCall.ZodToolDefinition.create({
              name: "EchoTool",
              description: "Echo input text",
              parameters: z.object({ text: z.string() }),
              execute: async ({ text }: { text: string }) => [
                llm.TextBlock.create({ text: `echo:${text}` }),
              ],
            }),
          );
          const meta = digestStore.digests.get(id)?.get(kimiSubagent.KimiSubagentMetaField);
          const profile = meta ? parentSubagents?.profiles.get(meta.profileName) : undefined;
          if (profile && parentSubagents) {
            parentSubagents.hooks.setupSubagent.run(
              {
                scope,
                agentId: brand<KimiSubagentId>(id),
                profile,
                cwd: process.cwd(),
              },
              () => {},
            );
          }
        });
      }
      next();
    });
  });

  await root.ready();

  const providerScope = root
    .get(providers.ModelProviderManager)
    .createProviderScope(brand<ModelProviderId>("mock"));
  providerScope.provide(
    providers.ModelProvider,
    di.createDescriptor(mock.ScriptedMockLlmProvider, {
      providerId: brand<ModelProviderId>("mock"),
      models: [{ id: "mock-model", name: "Mock", provider: "mock" }],
      handler,
    }),
  );
  await providerScope.ready();
  const scripted = providerScope.get(providers.ModelProvider);

  const manager = root.get(sessions.SessionManager);
  const parentId = await manager.create({ id: brand<SessionId>("kimi-subagent-test-session") });
  const sessionScope = manager.sessions.get(parentId)!.scope;
  sessionScope.get(modelSelection.ModelSelectionService).select(brand<ModelId>("mock-model"));

  const service = sessionScope.get(kimiSubagent.KimiSubagentService);
  service.configure({
    defaultSecondaryModel: "mock-model",
    secondaryModels: [{ alias: "mock-model", provider: "mock", model: "mock-model" }],
  });
  service.profiles.register({
    name: "echo-test",
    description: "Test profile with EchoTool",
    tools: ["EchoTool"],
    roleInstructions: "Use EchoTool.",
    readOnly: true,
  });

  return { root, service, scripted };
}

describe("kimi-subagent multi-step AgentLoop execution", () => {
  it("completes multi-step tool call loops before returning final reply", async () => {
    const { root, service, scripted } = await createSubagentHarness(async (ctx) => {
      if (ctx.sessionCallIndex === 0) {
        ctx.toolCall("EchoTool", { text: "hello" });
        return "Calling echo tool...";
      }
      return "Final answer after echo.";
    });

    try {
      const handle = await service.launch({
        profileName: "echo-test",
        description: "Multi-step echo",
        prompt: "Run EchoTool and report the final answer.",
      });
      const outcome = await handle.completion;

      expect(service.snapshot(handle.agentId)?.toolCount).toBe(1);
      expect(scripted.requests).toHaveLength(2);
      expect(outcome.error).toBeUndefined();
      expect(outcome.status).toBe("completed");
      expect(outcome.stopReason).toBe("completed");
      expect(outcome.result).toBe("Final answer after echo.");
    } finally {
      await root.get(modules.sqlite.SqliteService).close();
      root.dispose();
    }
  });

  it("stops and reports failure when an unhandled LLM error occurs", async () => {
    const { root, service, scripted } = await createSubagentHarness(async () => {
      throw new Error("Simulated provider failure 500");
    });

    try {
      const handle = await service.launch({
        profileName: "echo-test",
        description: "Error termination",
        prompt: "Trigger provider error.",
      });
      const outcome = await handle.completion;

      expect(outcome.status).toBe("failed");
      expect(outcome.stopReason).toBe("provider_error");
      expect(outcome.error).toContain("Simulated provider failure 500");
      expect(scripted.requests.length).toBeGreaterThanOrEqual(1);
    } finally {
      await root.get(modules.sqlite.SqliteService).close();
      root.dispose();
    }
  });
});
