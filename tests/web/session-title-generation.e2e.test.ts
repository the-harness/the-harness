import { describe, expect, it, vi } from "vite-plus/test";
import * as web from "../../apps/web/src/server/scope.ts";
import * as presetsMod from "../../packages/agent-preset/src/index.ts";
import * as chat from "../../packages/chat-control/src/index.ts";
import * as contextMod from "../../packages/context/src/index.ts";
import * as deepseekMod from "../../packages/deepseek/src/index.ts";
import * as diMod from "../../packages/di/src/index.ts";
import * as llm from "../../packages/llm/src/index.ts";
import * as models from "../../packages/model-provider/src/index.ts";
import * as selectionMod from "../../packages/model-selection/src/index.ts";
import * as selectionSetups from "../../packages/model-selection/src/setups.ts";
import * as modelMod from "../../packages/model/src/index.ts";
import * as digests from "../../packages/session-digest/src/index.ts";
import * as sessions from "../../packages/session-manager/src/index.ts";
import * as titlesMod from "../../packages/session-title/src/index.ts";
import * as transport from "../../packages/transport/src/index.ts";
import * as variantsMod from "../../packages/variants/src/index.ts";
import { ownerMeta } from "../helpers/access.ts";
import { serverCalls } from "../helpers/server-calls.ts";
import { stubServerEnv } from "../helpers/test-lifecycle.ts";

function buildSseResponse(text: string, stopReason = "end_turn"): Response {
  const frames = [
    {
      type: "message_start",
      message: { usage: { input_tokens: 24, output_tokens: 0 } },
    },
    {
      type: "content_block_start",
      index: 0,
      content_block: { type: "text", text: "" },
    },
    {
      type: "content_block_delta",
      index: 0,
      delta: { type: "text_delta", text },
    },
    {
      type: "content_block_stop",
      index: 0,
    },
    {
      type: "message_delta",
      delta: { stop_reason: stopReason },
      usage: { output_tokens: 6 },
    },
    {
      type: "message_stop",
    },
  ];
  const payload = frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join("");
  return new Response(payload, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

describe("session title generation", () => {
  it("consumes lazy DeepSeek streams, uses active model selection, and budgets reasoning models", async () => {
    stubServerEnv();
    const titleRequests: Array<Record<string, unknown>> = [];
    let nextTitleStopReason = "end_turn";
    let nextTitleText = '"Lazy DeepSeek Title."';

    const fakeFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith("/models")) {
        return new Response(JSON.stringify({ data: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      const system = typeof body.system === "string" ? body.system : "";
      if (system.startsWith("Generate a concise, single-line title")) {
        titleRequests.push(body);
        return buildSseResponse(nextTitleText, nextTitleStopReason);
      }
      return buildSseResponse("Assistant reply.");
    };

    const root = web.createServerScope();
    try {
      await root.ready();
      const providerManager = root.get(models.ModelProviderManager);

      const firstProvider = deepseekMod.createDeepSeekProviderScope(providerManager, {
        id: "first",
        apiKey: "test-key",
        baseUrl: "http://deepseek.mock/v1",
        catalogRefreshIntervalMs: false,
        fetch: fakeFetch,
        models: [
          {
            id: "non-reasoning-first",
            name: "First Non-Reasoning",
            reasoning: false,
            contextWindow: 131_072,
            maxTokens: 8_192,
            inputModalities: [modelMod.TextModality.create()],
            outputModalities: [modelMod.TextModality.create()],
          },
        ],
      });
      const secondProvider = deepseekMod.createDeepSeekProviderScope(providerManager, {
        id: "second",
        apiKey: "test-key",
        baseUrl: "http://deepseek.mock/v1",
        catalogRefreshIntervalMs: false,
        fetch: fakeFetch,
        models: [
          {
            id: "mandatory-reasoner",
            name: "Second Mandatory Reasoner",
            reasoning: ["low", "high"],
            defaultReasoning: "high",
            supportsReasoningEffort: true,
            contextWindow: 131_072,
            maxTokens: 8_192,
            inputModalities: [modelMod.TextModality.create()],
            outputModalities: [modelMod.TextModality.create()],
          },
        ],
      });

      try {
        await Promise.all([firstProvider.ready(), secondProvider.ready()]);

        const customPresetId =
          "custom-default" as import("../../packages/agent-preset/src/index.ts").AgentPresetId;
        @variantsMod.variant("test:session-title:custom-default-preset")
        class CustomDefaultPreset extends presetsMod.AgentPreset {
          override readonly id = customPresetId;
          override readonly name = "Custom Default";
          override readonly description = "Custom default preset";
          override readonly icon = presetsMod.DEFAULT_AGENT_PRESET_ICON;
          override prepare(): void {
            class CustomModelSelectionService extends selectionMod.ModelSelectionService {
              override get models() {
                const list = super.models ?? [];
                const idx = list.findIndex((m) => m.id === "second/mandatory-reasoner");
                return idx > 0 ? [list[idx]!, ...list.slice(0, idx), ...list.slice(idx + 1)] : list;
              }
            }
            diMod.useServices([[selectionMod.ModelSelectionService, CustomModelSelectionService]]);
            selectionSetups.useModelSelectionSessionSync();
          }
          override setup(): void {}
        }
        const presetRegistry = root.get(presetsMod.AgentPresetRegistry);
        root.run(() => {
          presetRegistry.usePreset(CustomDefaultPreset.create());
        });

        const requests = serverCalls(root.get(transport.ServerTransport), ownerMeta());
        const digestStore = root.get(digests.SessionDigestStore);
        const sessionManager = root.get(sessions.SessionManager);

        const sendFirstMessage = async (id: string, text: string) => {
          digestStore
            .get(id as never)
            .set(presetsMod.sessionPresetField, presetRegistry.presets.get(customPresetId)!);
          await requests.handleCall("sessions.create", [], { id, workspaceId: "default" });
          const sessionScope = sessionManager.sessions.get(id as never)?.scope!;
          await sessionScope.ready();
          expect(sessionScope.get(selectionMod.ModelSelectionService).current).toBe(
            "second/mandatory-reasoner",
          );
          expect(
            digestStore.digests.get(id as never)?.get(selectionMod.sessionModelIdField),
          ).toBeUndefined();

          const idle = sessionScope.get(chat.ChatControlService).waitForIdle();
          sessionScope
            .get(contextMod.Context)
            .pending.push(llm.UserMessage.create({ content: [llm.TextBlock.create({ text })] }));
          await idle;
        };

        await sendFirstMessage(
          "lazy-deepseek-session",
          "Investigate why DeepSeek lazy streams never settle session title generation",
        );

        await vi.waitFor(() => {
          expect(
            digestStore.digests
              .get("lazy-deepseek-session" as never)
              ?.get(titlesMod.sessionTitleSourceField),
          ).toBe("generated");
        });

        expect(
          digestStore.digests
            .get("lazy-deepseek-session" as never)
            ?.get(titlesMod.sessionTitleField),
        ).toBe("Lazy DeepSeek Title");
        expect(titleRequests).toHaveLength(1);
        expect(titleRequests[0]).toMatchObject({
          model: "mandatory-reasoner",
          max_tokens: 1024,
          thinking: { type: "enabled" },
          output_config: { effort: "low" },
        });

        // Truncated / errored LLM responses must keep the fallback title rather than applying partial text.
        nextTitleStopReason = "max_tokens";
        nextTitleText = "Truncated mid-wo";
        const secondPrompt =
          "Draft a migration checklist for persistent workspace storage bindings";
        await sendFirstMessage("truncated-title-session", secondPrompt);

        await vi.waitFor(() => {
          expect(titleRequests).toHaveLength(2);
        });
        await new Promise((resolve) => setTimeout(resolve, 20));

        expect(
          digestStore.digests
            .get("truncated-title-session" as never)
            ?.get(titlesMod.sessionTitleSourceField),
        ).toBe("fallback");
        expect(
          digestStore.digests
            .get("truncated-title-session" as never)
            ?.get(titlesMod.sessionTitleField),
        ).toBe(`${secondPrompt.slice(0, 42)}...`);
      } finally {
        secondProvider.dispose();
        firstProvider.dispose();
      }
    } finally {
      root.dispose();
    }
  });
});
