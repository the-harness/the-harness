import { brand } from "@harness/brand";
import type { AgentPresetId } from "@harness/agent-preset/types";
import type { ModelProviderId } from "@harness/model";
import { expect, it, vi } from "vite-plus/test";
import * as web from "../../apps/web/src/server/scope.ts";
import * as presetTypesMod from "../../packages/agent-preset/src/types.ts";
import * as chatControlMod from "../../packages/chat-control/src/index.ts";
import * as contextMod from "../../packages/context/src/index.ts";
import * as di from "../../packages/di/src/index.ts";
import * as dshSubagentMod from "../../packages/dsh-subagent/src/index.ts";
import * as llmMod from "../../packages/llm/src/index.ts";
import * as mockLlmMod from "../../packages/mock-llm/src/index.ts";
import * as modelProviderMod from "../../packages/model-provider/src/index.ts";
import * as digestMod from "../../packages/session-digest/src/index.ts";
import * as managerMod from "../../packages/session-manager/src/index.ts";
it("delivers a single completion notice with the subagent name after multi-step tool calls", async () => {
  vi.stubEnv("HARNESS_DATA_DIR", ":memory:");
  vi.stubEnv("HARNESS_SECRET_STORAGE_KEY_FILE", undefined);
  vi.stubEnv("ANTHROPIC_AUTH_TOKEN", undefined);
  vi.stubEnv("DEEPSEEK_API_KEY", undefined);
  try {

    const runtime = web.createServerScope();
    await runtime.ready();
    try {
      let subagentSteps = 0;
      const providerScope = runtime
        .get(modelProviderMod.ModelProviderManager)
        .createProviderScope(brand<ModelProviderId>("mock"));
      providerScope.provide(
        modelProviderMod.ModelProvider,
        di.createDescriptor(mockLlmMod.ScriptedMockLlmProvider, async (ctx) => {
          subagentSteps += 1;
          if (subagentSteps === 1) {
            ctx.toolCall("tc-1", "list_agents", {});
          } else if (subagentSteps === 2) {
            ctx.toolCall("tc-2", "list_agents", {});
          } else {
            ctx.text("Subagent final summary.");
          }
          await ctx.flush();
        }),
      );
      await providerScope.ready();

      const manager = runtime.get(managerMod.SessionManager);
      const digestStore = runtime.get(digestMod.SessionDigestStore);
      const parentId = await manager.create({ draft: false });
      digestStore
        .get(parentId)
        .set(
          presetTypesMod.sessionPresetField,
          runtime.get(presetsMod.AgentPresetRegistry).presets.get(brand<AgentPresetId>("dsh"))!,
        );
      await runtime.ready();

      const parentScope = manager.sessions.get(parentId)!.scope;
      await parentScope.ready();
      const parentContext = parentScope.get(contextMod.Context);
      const parentDshSubagent = parentScope.get(dshSubagentMod.DshSubagentService);
      const parentControl = parentScope.get(chatControlMod.ChatControlService);

      // Observe every Background subagent notice pushed to parentContext (pending or committed).
      const seenIds = new Set<string>();
      const notices: string[] = [];
      const collectNotices = async () => {
        for (const item of parentContext.pending) {
          if (item instanceof llmMod.UserMessage && !seenIds.has(item.id)) {
            const text = llmMod.extractText(item.content);
            if (text.includes("Background subagent")) {
              seenIds.add(item.id);
              notices.push(text);
            }
          }
        }
        for await (const entry of parentContext.readBackward()) {
          const item = entry.message;
          if (item instanceof llmMod.UserMessage && !seenIds.has(item.id)) {
            const text = llmMod.extractText(item.content);
            if (text.includes("Background subagent")) {
              seenIds.add(item.id);
              notices.push(text);
            }
          }
        }
      };

      const started = await parentDshSubagent.launchSubagent({
        name: "readme-reader",
        description: "Read README",
        prompt: "Inspect and summarize.",
        fork: false,
      });
      expect(started).toBe("started subagent readme-reader");

      // Wait for subagent to complete all 3 steps and notify parent, and parent to settle.
      await vi.waitFor(
        async () => {
          await collectNotices();
          expect(notices.length > 0 && !parentControl.active.value).toBe(true);
        },
        { timeout: 10_000, interval: 50 },
      );
      await new Promise((r) => setTimeout(r, 250));
      await collectNotices();

      expect(subagentSteps).toBeGreaterThanOrEqual(3);
      expect(notices).toHaveLength(1);
      expect(notices[0]).toContain("Background subagent readme-reader finished");
      expect(notices[0]).toContain("Subagent final summary.");
      expect(notices[0]).not.toContain("Background subagent lead");
      expect(notices[0]).not.toContain("It left no closing message.");
    } finally {
      runtime.dispose();
    }
  } finally {
    vi.unstubAllEnvs();
  }
}, 20_000);
