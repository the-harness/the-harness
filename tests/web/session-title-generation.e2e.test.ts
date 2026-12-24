import { brand } from "@harness/brand";
import type { ModelId } from "@harness/model";
import { describe, expect, it, vi } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";
import { serverCalls } from "../helpers/server-calls.ts";
import { createOwnerMeta } from "../helpers/access.ts";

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
    const modules = await createHarnessModules();
    const ownerMeta = await createOwnerMeta(modules.load);
    vi.stubEnv("HARNESS_DATA_DIR", ":memory:");
    vi.stubEnv("HARNESS_SECRET_STORAGE_KEY_FILE", undefined);
    vi.stubEnv("ANTHROPIC_AUTH_TOKEN", undefined);
    vi.stubEnv("DEEPSEEK_API_KEY", undefined);
    try {
      const [
        web,
        chat,
        contextMod,
        deepseekMod,
        llm,
        modelMod,
        models,
        selectionMod,
        presetsMod,
        variantsMod,
        transport,
        sessions,
        digests,
        titlesMod,
      ] = await Promise.all([
        modules.load<typeof import("../../apps/web/src/server/scope.ts")>(
          "/apps/web/src/server/scope.ts",
        ),
        modules.load<typeof import("../../packages/chat-control/src/index.ts")>(
          "/packages/chat-control/src/index.ts",
        ),
        modules.load<typeof import("../../packages/context/src/index.ts")>(
          "/packages/context/src/index.ts",
        ),
        modules.load<typeof import("../../packages/deepseek/src/index.ts")>(
          "/packages/deepseek/src/index.ts",
        ),
        modules.load<typeof import("../../packages/llm/src/index.ts")>("/packages/llm/src/index.ts"),
        modules.load<typeof import("../../packages/model/src/index.ts")>(
          "/packages/model/src/index.ts",
        ),
        modules.load<typeof import("../../packages/model-provider/src/index.ts")>(
          "/packages/model-provider/src/index.ts",
        ),
        modules.load<typeof import("../../packages/model-selection/src/index.ts")>(
          "/packages/model-selection/src/index.ts",
        ),
        modules.load<typeof import("../../packages/agent-preset/src/index.ts")>(
          "/packages/agent-preset/src/index.ts",
        ),
        modules.load<typeof import("../../packages/variants/src/index.ts")>(
          "/packages/variants/src/index.ts",
        ),
        modules.load<typeof import("../../packages/transport/src/index.ts")>(
          "/packages/transport/src/index.ts",
        ),
        modules.load<typeof import("../../packages/session-manager/src/index.ts")>(
          "/packages/session-manager/src/index.ts",
        ),
        modules.load<typeof import("../../packages/session-digest/src/index.ts")>(
          "/packages/session-digest/src/index.ts",
        ),
        modules.load<typeof import("../../packages/session-title/src/index.ts")>(
          "/packages/session-title/src/index.ts",
        ),
      ]);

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

          const diMod = await modules.load<typeof import("../../packages/di/src/index.ts")>(
            "/packages/di/src/index.ts",
          );
          @variantsMod.variant("test:session-title:custom-default-preset")
          class CustomDefaultPreset extends presetsMod.AgentPreset {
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
            }
            override setup(): void {}
          }
          const customPresetId =
            "custom-default" as import("../../packages/agent-preset/src/index.ts").AgentPresetId;
          const presetRegistry = root.get(presetsMod.AgentPresetRegistry);
          root.run(() => {
            presetRegistry.usePreset(
              CustomDefaultPreset.create({
                id: customPresetId,
                name: "Custom Default",
              }),
            );
          });

          const requests = serverCalls(root.get(transport.ServerTransport), ownerMeta);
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
    } finally {
      vi.unstubAllEnvs();
      await modules.close();
    }
  });
});
