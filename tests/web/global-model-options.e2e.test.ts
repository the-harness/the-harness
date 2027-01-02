import { resolve } from "node:path";
import { expect, it } from "vite-plus/test";
import { brand } from "@harness/brand";
import * as web from "../../apps/web/src/server/scope.ts";
import * as chat from "../../packages/chat-control/src/index.ts";
import * as configMod from "../../packages/config/src/index.ts";
import * as di from "../../packages/di/src/index.ts";
import * as llm from "../../packages/llm/src/index.ts";
import * as mock from "../../packages/mock-llm/src/index.ts";
import * as models from "../../packages/model-provider/src/index.ts";
import * as selection from "../../packages/model-selection/src/index.ts";
import { LlmModelInfo } from "../../packages/model/src/index.ts";
import * as sessionDigest from "../../packages/session-digest/src/index.ts";
import * as sessionManager from "../../packages/session-manager/src/index.ts";
import type { SessionId } from "../../packages/session-manager/src/types.ts";
import * as transport from "../../packages/transport/src/index.ts";
import * as variants from "../../packages/variants/src/index.ts";
import { ownerMeta } from "../helpers/access.ts";
import { createHarnessModules } from "../helpers/harness-modules.ts";
import { serverCalls } from "../helpers/server-calls.ts";
import { stubServerEnv } from "../helpers/test-lifecycle.ts";

it("reads global DefaultModelOptionsField for unpinned models and pins used models per session", async () => {
  stubServerEnv();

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
    const rpcServer = serverCalls(scope.get(transport.ServerTransport), ownerMeta());
    const sessions = scope.get(sessionManager.SessionManager);

    configStore.bucket("ui").set(selection.DefaultModelOptionsField.name, {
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
    configStore.bucket("ui").set(selection.DefaultModelOptionsField.name, {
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
});

it("persists UI-configured thinking effort across sessions through the ui config bucket", async () => {
  const modules = await createHarnessModules({
    aliases: [
      { find: /^vue$/, replacement: resolve("node_modules/vue/dist/vue.runtime.esm-bundler.js") },
      { find: /^reactivity$/, replacement: resolve("apps/web/src/reactivity.ts") },
    ],
  });
  stubServerEnv();

  try {
    const { load } = modules;
    const [
      accessMod,
      serverCallsMod,
      webMod,
      chatMod,
      configMod2,
      diMod,
      llmMod,
      mockMod,
      modelsMod,
      selectionMod,
      modelMod,
      sessionDigestMod,
      sessionManagerMod,
      transportMod,
      rpcMod,
      streamMod,
      syncMod,
      uiConfigMod,
      configWorkbenchMod,
      uiSessionsMod,
      uiDigestMod,
      uiSelectionMod,
    ] = await Promise.all([
      load<typeof import("../helpers/access.ts")>("/tests/helpers/access.ts"),
      load<typeof import("../helpers/server-calls.ts")>("/tests/helpers/server-calls.ts"),
      load<typeof import("../../apps/web/src/server/scope.ts")>("/apps/web/src/server/scope.ts"),
      load<typeof import("../../packages/chat-control/src/index.ts")>("/packages/chat-control/src/index.ts"),
      load<typeof import("../../packages/config/src/index.ts")>("/packages/config/src/index.ts"),
      load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
      load<typeof import("../../packages/llm/src/index.ts")>("/packages/llm/src/index.ts"),
      load<typeof import("../../packages/mock-llm/src/index.ts")>("/packages/mock-llm/src/index.ts"),
      load<typeof import("../../packages/model-provider/src/index.ts")>("/packages/model-provider/src/index.ts"),
      load<typeof import("../../packages/model-selection/src/index.ts")>("/packages/model-selection/src/index.ts"),
      load<typeof import("../../packages/model/src/index.ts")>("/packages/model/src/index.ts"),
      load<typeof import("../../packages/session-digest/src/index.ts")>("/packages/session-digest/src/index.ts"),
      load<typeof import("../../packages/session-manager/src/index.ts")>("/packages/session-manager/src/index.ts"),
      load<typeof import("../../packages/transport/src/index.ts")>("/packages/transport/src/index.ts"),
      load<typeof import("../../packages/rpc/src/index.ts")>("/packages/rpc/src/index.ts"),
      load<typeof import("../../packages/stream/src/index.ts")>("/packages/stream/src/index.ts"),
      load<typeof import("../../packages/state-sync/src/index.ts")>("/packages/state-sync/src/index.ts"),
      load<typeof import("../../packages/config/src/ui/index.ts")>("/packages/config/src/ui/index.ts"),
      load<typeof import("../../packages/config/src/workbench.ts")>("/packages/config/src/workbench.ts"),
      load<typeof import("../../packages/session-manager/src/ui/index.ts")>("/packages/session-manager/src/ui/index.ts"),
      load<typeof import("../../packages/session-digest/src/ui.ts")>("/packages/session-digest/src/ui.ts"),
      load<typeof import("../../packages/model-selection/src/ui/index.ts")>("/packages/model-selection/src/ui/index.ts"),
    ]);

    const server = webMod.createServerScope();
    const client = diMod.Scope.createRoot();
    const observed: { session?: string; model: string; reasoning: unknown }[] = [];
    try {
      await server.ready();
      server
        .get(modelsMod.ModelProviderManager)
        .createProviderScope("mock")
        .provide(
          modelsMod.ModelProvider,
          diMod.createDescriptor(mockMod.ScriptedMockLlmProvider, {
            models: [
              modelMod.LlmModelInfo.create({
                id: brand("model-a"),
                provider: brand("mock"),
                name: "Model A",
              }).set(selectionMod.ReasoningCapabilityField, {
                supported: ["off", "low", "medium", "high"],
                default: "high",
              }),
            ],
            handler: async (ctx) => {
              observed.push({
                session: ctx.request.sessionId,
                model: ctx.request.model,
                reasoning: ctx.request.options?.get(selectionMod.ReasoningField),
              });
              ctx.text("ok");
            },
          }),
        );

      const routes = server.get(transportMod.ServerTransport);
      const meta = accessMod.ownerMeta();
      class MemoryTransport extends transportMod.TransportClient {
        override call(route: string, options?: transport.TransportCallOptions) {
          return transportMod.dispatchServerCall(routes, route, { ...options, meta });
        }
        override stream(route: string, options?: transport.TransportStreamOptions) {
          return transportMod.dispatchServerStream(routes, route, { ...options, meta });
        }
      }

      client.provideAll([
        [transportMod.TransportClient, MemoryTransport],
        rpcMod.RpcClientService,
        streamMod.StreamClientService,
        syncMod.StateSyncClientService,
        uiConfigMod.UiConfigStoreService,
        uiConfigMod.UiConfigService,
        uiSessionsMod.UiSessionManagerService,
        uiDigestMod.UiSessionDigestService,
        uiSelectionMod.UiModelSelectionService,
      ]);
      client.setup(() => {
        configWorkbenchMod.useConfigLayers();
      });
      await client.ready();

      const sessions = server.get(sessionManagerMod.SessionManager);
      const rpcServer = serverCallsMod.serverCalls(routes, meta);

      const session1Id = brand<SessionId>("ui-session-1");
      await sessions.create({ id: session1Id, draft: true });
      await sessions.sessions.get(session1Id)!.scope.ready();
      await expect
        .poll(() =>
          client
            .get(uiSessionsMod.UiSessionManagerService)
            .sessions.value.some((s) => s.id === session1Id),
        )
        .toBe(true);

      const picker1 = client.get(uiSelectionMod.UiModelSelectionService).forSession(session1Id);
      await picker1.ensureModels();
      picker1.options.value = { reasoning: "medium" };

      await expect
        .poll(
          () =>
            (
              server
                .get(configMod2.ConfigStoreService)
                .bucket("ui")
                .get(selectionMod.DefaultModelOptionsField.name) as
                | Record<string, Record<string, unknown>>
                | undefined
            )?.["model-a"]?.reasoning,
        )
        .toBe("medium");

      const session2Id = brand<SessionId>("ui-session-2");
      await sessions.create({ id: session2Id, draft: true });
      await sessions.sessions.get(session2Id)!.scope.ready();
      await expect
        .poll(() =>
          client
            .get(uiSessionsMod.UiSessionManagerService)
            .sessions.value.some((s) => s.id === session2Id),
        )
        .toBe(true);

      const picker2 = client.get(uiSelectionMod.UiModelSelectionService).forSession(session2Id);
      await picker2.ensureModels();
      expect(picker2.options.value.reasoning).toBe("medium");

      await rpcServer.handleCall("sessions.undraft", [], { id: session2Id });
      const activeSession2 = sessions.sessions.get(session2Id)!.scope;
      await activeSession2.ready();
      activeSession2.get(chatMod.ChatControlService);

      await rpcServer.handleCall("chatQueue.push", [session2Id], {
        target: "pending",
        messages: [
          llmMod.Message.serialize(
            llmMod.UserMessage.create({ content: [llmMod.TextBlock.create({ text: "hello 2" })] }),
          ),
        ],
      });

      await expect.poll(() => observed.length).toBe(1);
      expect(observed[0]).toMatchObject({ model: "model-a", reasoning: "medium" });
      expect(
        activeSession2
          .get(sessionDigestMod.SessionDigestService)
          .get(selectionMod.SessionModelOptionsField)?.reasoning,
      ).toBe("medium");
    } finally {
      client.dispose();
      server.dispose();
    }
  } finally {
    await modules.close();
  }
});
