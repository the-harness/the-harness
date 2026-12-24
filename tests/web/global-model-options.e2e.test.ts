import { expect, it, vi } from "vite-plus/test";
import { brand } from "@harness/brand";
import type { SessionId } from "../../packages/session-manager/src/types.ts";
import { createHarnessModules } from "../helpers/harness-modules.ts";
import { serverCalls } from "../helpers/server-calls.ts";
import { createOwnerMeta } from "../helpers/access.ts";

it("reads global DefaultModelOptionsField for unpinned models and pins used models per session", async () => {
  const modules = await createHarnessModules();
  const ownerMeta = await createOwnerMeta(modules.load);
  vi.stubEnv("HARNESS_DATA_DIR", ":memory:");
  vi.stubEnv("HARNESS_SECRET_STORAGE_KEY_FILE", undefined);
  vi.stubEnv("ANTHROPIC_AUTH_TOKEN", undefined);
  vi.stubEnv("DEEPSEEK_API_KEY", undefined);
  try {
    const [chat, configMod, di, llm, mock, models, selection, sessionDigest, sessionManager, transport, variants, web] =
      await Promise.all([
        modules.load<typeof import("../../packages/chat-control/src/index.ts")>("/packages/chat-control/src/index.ts"),
        modules.load<typeof import("../../packages/config/src/index.ts")>("/packages/config/src/index.ts"),
        modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
        modules.load<typeof import("../../packages/llm/src/index.ts")>("/packages/llm/src/index.ts"),
        modules.load<typeof import("../../packages/mock-llm/src/index.ts")>("/packages/mock-llm/src/index.ts"),
        modules.load<typeof import("../../packages/model-provider/src/index.ts")>("/packages/model-provider/src/index.ts"),
        modules.load<typeof import("../../packages/model-selection/src/index.ts")>("/packages/model-selection/src/index.ts"),
        modules.load<typeof import("../../packages/session-digest/src/index.ts")>("/packages/session-digest/src/index.ts"),
        modules.load<typeof import("../../packages/session-manager/src/index.ts")>("/packages/session-manager/src/index.ts"),
        modules.load<typeof import("../../packages/transport/src/index.ts")>("/packages/transport/src/index.ts"),
        modules.load<typeof import("../../packages/variants/src/index.ts")>("/packages/variants/src/index.ts"),
        modules.load<typeof import("../../apps/web/src/server/scope.ts")>("/apps/web/src/server/scope.ts"),
      ]);
    const { LlmModelInfo } = await modules.load<typeof import("../../packages/model/src/index.ts")>(
      "/packages/model/src/index.ts",
    );

    const scope = web.createServerScope();
    const observed: { session?: string; model: string; reasoning: unknown }[] = [];
    try {
      await scope.ready();
      scope
        .get(models.ModelProviderManager)
        .createProviderScope("mock")
        .provide(
          models.ModelProvider,
          di.createDescriptor(mock.ScriptedMockLlmProvider, {
            models: [
              LlmModelInfo.create({
                id: brand("model-a"),
                provider: brand("mock"),
                name: "Model A",
              }).set(selection.ReasoningCapabilityField, {
                supported: ["off", "low", "medium", "high"],
                default: "high",
              }),
              LlmModelInfo.create({
                id: brand("model-b"),
                provider: brand("mock"),
                name: "Model B",
              }).set(selection.ReasoningCapabilityField, {
                supported: ["off", "low", "medium", "high"],
                default: "high",
              }),
            ],
            handler: async (ctx) => {
              observed.push({
                session: ctx.request.sessionId,
                model: ctx.request.model,
                reasoning: ctx.request.options?.get(selection.ReasoningField),
              });
              ctx.text("ok");
            },
          }),
        );

      const configStore = scope.get(configMod.ConfigStoreService);
      const rpcServer = serverCalls(scope.get(transport.ServerTransport), ownerMeta);
      const sessions = scope.get(sessionManager.SessionManager);

      configStore.bucket("user").set(selection.DefaultModelOptionsField.name, {
        "model-a": { reasoning: "medium" },
      });

      const session1Id = brand<SessionId>("session-1");
      await sessions.create({ id: session1Id, draft: true });
      const session1 = sessions.sessions.get(session1Id)!.scope;
      await session1.ready();
      const selection1 = session1.get(selection.ModelSelectionService);

      // Before sending, session 1 reads global DefaultModelOptionsField for model-a ("medium").
      expect(
        selection1.modelScope?.getOptional(variants.ExtensibleFields)?.get(selection.ReasoningField),
      ).toBe("medium");

      // Send a message in session 1 so model-a is used and pinned in session 1's digest.
      await rpcServer.handleCall("sessions.undraft", [], { id: session1Id });
      const activeSession1 = sessions.sessions.get(session1Id)!.scope;
      await activeSession1.ready();
      activeSession1.get(chat.ChatControlService);
      const activeSelection1 = activeSession1.get(selection.ModelSelectionService);
      await rpcServer.handleCall("chatQueue.push", [session1Id], {
        target: "pending",
        messages: [
          llm.Message.serialize(
            llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "hello 1" })] }),
          ),
        ],
      });
      await expect.poll(() => observed.length).toBe(1);
      expect(observed[0]).toMatchObject({ model: "model-a", reasoning: "medium" });
      expect(
        activeSession1.get(sessionDigest.SessionDigestService).get(selection.SessionModelOptionsField)
          ?.reasoning,
      ).toBe("medium");

      // Update global DefaultModelOptionsField for model-a to "low" and model-b to "low".
      configStore.bucket("user").set(selection.DefaultModelOptionsField.name, {
        "model-a": { reasoning: "low" },
        "model-b": { reasoning: "low" },
      });

      // Session 1's active model-a remains pinned at "medium".
      expect(
        activeSelection1.modelScope?.getOptional(variants.ExtensibleFields)?.get(selection.ReasoningField),
      ).toBe("medium");

      // Switching session 1 to model-b clears the session-pinned option and reads global DefaultModelOptionsField ("low").
      await rpcServer.handleCall("modelSelection.configure", [session1Id], { modelId: "model-b" });
      expect(
        activeSelection1.modelScope?.getOptional(variants.ExtensibleFields)?.get(selection.ReasoningField),
      ).toBe("low");

      // A new session 2 picks up the updated global default ("low") for model-a.
      const session2Id = brand<SessionId>("session-2");
      await sessions.create({ id: session2Id, draft: true });
      const session2 = sessions.sessions.get(session2Id)!.scope;
      await session2.ready();
      expect(
        session2
          .get(selection.ModelSelectionService)
          .modelScope?.getOptional(variants.ExtensibleFields)
          ?.get(selection.ReasoningField),
      ).toBe("low");
    } finally {
      scope.dispose();
    }
  } finally {
    await modules.close();
  }
});
