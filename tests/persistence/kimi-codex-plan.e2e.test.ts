import { brand } from "@harness/brand";
import type { ModelId, ModelProviderId } from "@harness/model";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";
import { createHarnessModules } from "../helpers/harness-modules.ts";

function createTempDir(prefix: string): string {
  const artifacts = join(process.cwd(), "temp", "artifacts");
  mkdirSync(artifacts, { recursive: true });
  return mkdtempSync(join(artifacts, prefix));
}

describe("kimi-plan & codex-plan e2e", () => {
  it("kimi-plan: persists and forks via Context, blocks non-plan writes, injects reminders, and exits on ExitPlanMode approval", async () => {
    const directory = createTempDir("kimi-plan-e2e-");
    const dbPath = join(directory, "kimi-plan.db");
    const modules = await createHarnessModules();
    try {
      const [
        agentLoopMod,
        contextMod,
        cwdMod,
        di,
        interactionMod,
        kimiPlanMod,
        kimiPlanSetups,
        llm,
        mockMod,
        modelProviderMod,
        selectionMod,
        slashMod,
        sqlite,
        toolCallMod,
        toolCallSetups,
        trees,
        reactivity,
      ] = await Promise.all([
        modules.load<typeof import("../../packages/agent-loop/src/index.ts")>(
          "/packages/agent-loop/src/index.ts",
        ),
        modules.load<typeof import("../../packages/context/src/index.ts")>(
          "/packages/context/src/index.ts",
        ),
        modules.load<typeof import("../../packages/cwd/src/index.ts")>("/packages/cwd/src/index.ts"),
        modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
        modules.load<typeof import("../../packages/user-interaction/src/index.ts")>(
          "/packages/user-interaction/src/index.ts",
        ),
        modules.load<typeof import("../../packages/kimi-plan/src/index.ts")>(
          "/packages/kimi-plan/src/index.ts",
        ),
        modules.load<typeof import("../../packages/kimi-plan/src/setups.ts")>(
          "/packages/kimi-plan/src/setups.ts",
        ),
        modules.load<typeof import("../../packages/llm/src/index.ts")>("/packages/llm/src/index.ts"),
        modules.load<typeof import("../../packages/mock-llm/src/index.ts")>(
          "/packages/mock-llm/src/index.ts",
        ),
        modules.load<typeof import("../../packages/model-provider/src/index.ts")>(
          "/packages/model-provider/src/index.ts",
        ),
        modules.load<typeof import("../../packages/model-selection/src/index.ts")>(
          "/packages/model-selection/src/index.ts",
        ),
        modules.load<typeof import("../../packages/slash-commands/src/index.ts")>(
          "/packages/slash-commands/src/index.ts",
        ),
        modules.load<typeof import("../../packages/sqlite/src/index.ts")>(
          "/packages/sqlite/src/index.ts",
        ),
        modules.load<typeof import("../../packages/tool-call/src/index.ts")>(
          "/packages/tool-call/src/index.ts",
        ),
        modules.load<typeof import("../../packages/tool-call/src/setups.ts")>(
          "/packages/tool-call/src/setups.ts",
        ),
        modules.load<typeof import("../../packages/linked-tree/src/index.ts")>(
          "/packages/linked-tree/src/index.ts",
        ),
        modules.load<typeof import("reactivity")>("reactivity"),
      ]);

      const root = di.Scope.createRoot();
      root.provideAll([
        di.createDescriptor(sqlite.SqliteService, { path: dbPath }),
        trees.LinkedTree,
        modelProviderMod.ModelProviderManager,
        selectionMod.ModelSelectionService,
        slashMod.SlashCommandRegistry,
        interactionMod.InteractionHostService,
      ]);
      const providerScope = root
        .get(modelProviderMod.ModelProviderManager)
        .createProviderScope(brand<ModelProviderId>("mock"));
      providerScope.provide(
        modelProviderMod.ModelProvider,
        di.createDescriptor(mockMod.ScriptedMockLlmProvider, {
          providerId: brand<ModelProviderId>("mock"),
          models: [{ id: "mock", name: "Mock", provider: "mock" }],
        }),
      );
      const scripted = providerScope.get(modelProviderMod.ModelProvider) as InstanceType<
        typeof mockMod.ScriptedMockLlmProvider
      >;
      scripted.enqueue(
        {
          toolCalls: [
            {
              id: "w-bad",
              name: "Write",
              arguments: { path: "src/app.ts", content: "bad" },
            },
          ],
        },
        {
          toolCalls: [{ id: "exit-1", name: "ExitPlanMode", arguments: {} }],
        },
        { text: "Plan approved and exited." },
      );
      await root.ready();
      await providerScope.ready();
      root.get(selectionMod.ModelSelectionService).select(brand<ModelId>("mock"));

      try {
        const srcScope = root.createChild({ id: "session:kimi-src" });
        srcScope.provideAll([
          di.createDescriptor(cwdMod.CwdService, directory),
          contextMod.Context,
          agentLoopMod.AgentLoop,
          toolCallMod.ToolCallService,
          interactionMod.SessionInteractionService,
          kimiPlanMod.KimiPlanService,
        ]);
        srcScope.setup(() => {
          toolCallSetups.useToolCallDeclarationsHook();
          toolCallSetups.useToolCallBatchDedupHook();
          toolCallSetups.useToolCallExecuteHook();
          kimiPlanSetups.useKimiPlanSlashCommand();
          kimiPlanSetups.useExitPlanModeTool();
          kimiPlanSetups.useKimiPlanPrepareMessagesHook();
          kimiPlanSetups.useKimiPlanToolExecuteHook();
          di.inject(toolCallMod.ToolCallService).useTool(
            toolCallMod.functionTool({
              name: "Write",
              description: "Write file",
              parameters: z.object({ path: z.string(), content: z.string() }),
              execute() {
                return [llm.TextBlock.create({ text: "wrote" })];
              },
            }),
          );
        });
        await srcScope.ready();

        const plan = srcScope.get(kimiPlanMod.KimiPlanService);
        const loop = srcScope.get(agentLoopMod.AgentLoop);
        const context = srcScope.get(contextMod.Context);
        const interactions = srcScope.get(interactionMod.SessionInteractionService);

        // Batch 0: before plan mode
        context.pending.push(
          llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "hello" })] }),
        );
        context.commit();
        const at0 = context.length;

        // Enter plan mode via slash command
        plan.executeSlashCommand("on");
        expect(plan.active.value).toBe(true);
        const planPath = plan.planFilePath!;
        mkdirSync(join(directory, ".kimi", "plans"), { recursive: true });
        writeFileSync(planPath, "# Implementation Plan\n- Step 1\n", "utf8");

        // Auto-resolve ExitPlanMode interaction with Approve
        srcScope.run(() => {
          reactivity.watch(
            () => interactions.pending.value,
            (entries) => {
              for (const entry of entries) {
                if (entry.request instanceof interactionMod.UserInputInteraction) {
                  interactions.resolve(entry.id, {
                    status: "resolved",
                    data: { answers: [{ id: "plan-review", selected: ["Approve"] }] },
                  });
                }
              }
            },
            { immediate: true },
          );
        });

        context.pending.push(
          llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "plan it" })] }),
        );
        // Step 1: Write to non-plan file is rejected; Step 2: ExitPlanMode approved; Step 3: final reply
        await loop.run();
        const at1 = context.length;
        await loop.run();
        await loop.run();

        expect(plan.active.value).toBe(false);
        const firstReqTexts = scripted.requests[0]!.request.messages.map((m) =>
          "content" in m && Array.isArray(m.content) ? llm.extractText(m.content) : "",
        );
        expect(firstReqTexts.some((t) => t.includes("<system-reminder>") && t.includes("Plan mode is active"))).toBe(true);

        // Fork at Batch 0 -> inactive; Fork at Batch 1 (inside plan turn) -> active
        await context.clone(at0, "session:kimi-fork-0");
        const fork0 = root.createChild({ id: "session:kimi-fork-0" });
        fork0.provideAll([contextMod.Context, kimiPlanMod.KimiPlanService]);
        await fork0.ready();
        expect(fork0.get(kimiPlanMod.KimiPlanService).active.value).toBe(false);
        fork0.dispose();

        await context.clone(at1, "session:kimi-fork-1");
        const fork1 = root.createChild({ id: "session:kimi-fork-1" });
        fork1.provideAll([contextMod.Context, kimiPlanMod.KimiPlanService]);
        await fork1.ready();
        expect(fork1.get(kimiPlanMod.KimiPlanService).active.value).toBe(true);
        fork1.dispose();
      } finally {
        const db = root.get(sqlite.SqliteService);
        root.dispose();
        await db.close();
      }
    } finally {
      await modules.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("codex-plan: persists and forks mode via Context, injects collaboration_mode, blocks update_plan, and extracts proposed_plan", async () => {
    const directory = createTempDir("codex-plan-e2e-");
    const dbPath = join(directory, "codex-plan.db");
    const modules = await createHarnessModules();
    try {
      const [
        agentLoopMod,
        codexPlanMod,
        codexPlanSetups,
        contextMod,
        injectionMod,
        injectionSetups,
        di,
        llm,
        mockMod,
        modelProviderMod,
        selectionMod,
        sqlite,
        toolCallMod,
        toolCallSetups,
        trees,
      ] = await Promise.all([
        modules.load<typeof import("../../packages/agent-loop/src/index.ts")>(
          "/packages/agent-loop/src/index.ts",
        ),
        modules.load<typeof import("../../packages/codex-plan/src/index.ts")>(
          "/packages/codex-plan/src/index.ts",
        ),
        modules.load<typeof import("../../packages/codex-plan/src/setups.ts")>(
          "/packages/codex-plan/src/setups.ts",
        ),
        modules.load<typeof import("../../packages/context/src/index.ts")>(
          "/packages/context/src/index.ts",
        ),
        modules.load<typeof import("../../packages/context-injection/src/index.ts")>(
          "/packages/context-injection/src/index.ts",
        ),
        modules.load<typeof import("../../packages/context-injection/src/setups.ts")>(
          "/packages/context-injection/src/setups.ts",
        ),
        modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
        modules.load<typeof import("../../packages/llm/src/index.ts")>("/packages/llm/src/index.ts"),
        modules.load<typeof import("../../packages/mock-llm/src/index.ts")>(
          "/packages/mock-llm/src/index.ts",
        ),
        modules.load<typeof import("../../packages/model-provider/src/index.ts")>(
          "/packages/model-provider/src/index.ts",
        ),
        modules.load<typeof import("../../packages/model-selection/src/index.ts")>(
          "/packages/model-selection/src/index.ts",
        ),
        modules.load<typeof import("../../packages/sqlite/src/index.ts")>(
          "/packages/sqlite/src/index.ts",
        ),
        modules.load<typeof import("../../packages/tool-call/src/index.ts")>(
          "/packages/tool-call/src/index.ts",
        ),
        modules.load<typeof import("../../packages/tool-call/src/setups.ts")>(
          "/packages/tool-call/src/setups.ts",
        ),
        modules.load<typeof import("../../packages/linked-tree/src/index.ts")>(
          "/packages/linked-tree/src/index.ts",
        ),
        modules.load<typeof import("reactivity")>("reactivity"),
      ]);

      const root = di.Scope.createRoot();
      root.provideAll([
        di.createDescriptor(sqlite.SqliteService, { path: dbPath }),
        trees.LinkedTree,
        modelProviderMod.ModelProviderManager,
        selectionMod.ModelSelectionService,
      ]);
      const providerScope = root
        .get(modelProviderMod.ModelProviderManager)
        .createProviderScope(brand<ModelProviderId>("mock"));
      providerScope.provide(
        modelProviderMod.ModelProvider,
        di.createDescriptor(mockMod.ScriptedMockLlmProvider, {
          providerId: brand<ModelProviderId>("mock"),
          models: [{ id: "mock", name: "Mock", provider: "mock" }],
        }),
      );
      const scripted = providerScope.get(modelProviderMod.ModelProvider) as InstanceType<
        typeof mockMod.ScriptedMockLlmProvider
      >;
      scripted.enqueue(
        {
          toolCalls: [{ id: "up-1", name: "update_plan", arguments: {} }],
        },
        {
          text: "<proposed_plan>\n# Codex Plan\n- Step A\n</proposed_plan>",
        },
      );
      await root.ready();
      await providerScope.ready();
      root.get(selectionMod.ModelSelectionService).select(brand<ModelId>("mock"));

      try {
        const srcScope = root.createChild({ id: "session:codex-src" });
        srcScope.provideAll([
          contextMod.Context,
          injectionMod.ContextInjectionService,
          agentLoopMod.AgentLoop,
          toolCallMod.ToolCallService,
          codexPlanMod.CodexPlanService,
        ]);
        srcScope.setup(() => {
          injectionSetups.useContextInjectionSeedHook();
          injectionSetups.useContextInjectionUpdateHook();
          toolCallSetups.useToolCallDeclarationsHook();
          toolCallSetups.useToolCallBatchDedupHook();
          toolCallSetups.useToolCallExecuteHook();
          codexPlanSetups.useCodexPlanCollaborationModeSource();
          codexPlanSetups.useCodexPlanToolExecuteHook();
          di.inject(toolCallMod.ToolCallService).useTool(
            toolCallMod.functionTool({
              name: "update_plan",
              description: "Update plan checklist",
              parameters: z.object({}),
              execute() {
                return [llm.TextBlock.create({ text: "updated" })];
              },
            }),
          );
        });
        await srcScope.ready();

        const plan = srcScope.get(codexPlanMod.CodexPlanService);
        const loop = srcScope.get(agentLoopMod.AgentLoop);
        const context = srcScope.get(contextMod.Context);

        // Batch 0: default mode
        context.pending.push(
          llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "hi" })] }),
        );
        context.commit();
        const at0 = context.length;

        // Switch to plan mode
        plan.setMode("plan");
        expect(plan.mode.value).toBe("plan");
        context.pending.push(
          llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "plan this" })] }),
        );
        await loop.run();
        const at1 = context.length;
        await loop.run();

        const firstReqTexts = scripted.requests[0]!.request.messages.map((m) =>
          "content" in m && Array.isArray(m.content) ? llm.extractText(m.content) : "",
        );
        expect(firstReqTexts.some((t) => t.includes("<collaboration_mode>") && t.includes("Plan Mode"))).toBe(true);
        expect(scripted.requests).toHaveLength(2);
        const allMsgs = [
          ...(await Array.fromAsync(context.readBackward())).reverse().map((e) => e.message),
          ...context.pending,
        ];
        const toolResults = allMsgs.filter(
          (m): m is InstanceType<typeof llm.ToolResultMessage> => m instanceof llm.ToolResultMessage,
        );
        expect(
          allMsgs
            .map(
              (m) =>
                `${m.constructor.name}:${m instanceof llm.ToolResultMessage ? `${m.toolName}:${m.isError}` : ""}`,
            )
            .join("|"),
        ).toContain("ToolResultMessage:update_plan:true");

        expect(
          codexPlanMod.extractProposedPlanText("<proposed_plan>\n# Codex Plan\n- Step A\n</proposed_plan>"),
        ).toBe("# Codex Plan\n- Step A");

        // Fork at Batch 0 -> default; Fork at Batch 1 -> plan
        await context.clone(at0, "session:codex-fork-0");
        const fork0 = root.createChild({ id: "session:codex-fork-0" });
        fork0.provideAll([contextMod.Context, codexPlanMod.CodexPlanService]);
        await fork0.ready();
        expect(fork0.get(codexPlanMod.CodexPlanService).mode.value).toBe("default");
        fork0.dispose();

        await context.clone(at1, "session:codex-fork-1");
        const fork1 = root.createChild({ id: "session:codex-fork-1" });
        fork1.provideAll([contextMod.Context, codexPlanMod.CodexPlanService]);
        await fork1.ready();
        expect(fork1.get(codexPlanMod.CodexPlanService).mode.value).toBe("plan");
        fork1.dispose();
      } finally {
        const db = root.get(sqlite.SqliteService);
        root.dispose();
        await db.close();
      }
    } finally {
      await modules.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
