import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import { expect, it, vi } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";
import { loadOwnerAuthority } from "../helpers/owner-authority.ts";

it("shares the running turn and the session's model with every web client viewing it", async () => {
  const modules = await createHarnessModules({
    aliases: [
      { find: /^reactivity$/, replacement: resolve(process.cwd(), "apps/web/src/reactivity.ts") },
      {
        find: /^@harness\/ui-menu$/,
        replacement: resolve(process.cwd(), "packages/ui-menu/src/menu.ts"),
      },
    ],
  });
  vi.stubEnv("HARNESS_DATA_DIR", ":memory:");
  vi.stubEnv("HARNESS_SECRET_STORAGE_KEY_FILE", undefined);
  vi.stubEnv("ANTHROPIC_AUTH_TOKEN", undefined);
  vi.stubEnv("DEEPSEEK_API_KEY", undefined);
  try {
    const [web, di, llm, models, mock, gateway, rpc, stream, stateSync, transport, webTransport, sqlite] =
      await Promise.all([
        modules.load<typeof import("../../apps/web/src/server/scope.ts")>(
          "/apps/web/src/server/scope.ts",
        ),
        modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
        modules.load<typeof import("../../packages/llm/src/index.ts")>(
          "/packages/llm/src/index.ts",
        ),
        modules.load<typeof import("../../packages/model-provider/src/index.ts")>(
          "/packages/model-provider/src/index.ts",
        ),
        modules.load<typeof import("../../packages/mock-llm/src/index.ts")>(
          "/packages/mock-llm/src/index.ts",
        ),
        modules.load<typeof import("../../packages/gateway/src/web.ts")>(
          "/packages/gateway/src/web.ts",
        ),
        modules.load<typeof import("../../packages/rpc/src/index.ts")>(
          "/packages/rpc/src/index.ts",
        ),
        modules.load<typeof import("../../packages/stream/src/index.ts")>(
          "/packages/stream/src/index.ts",
        ),
        modules.load<typeof import("../../packages/state-sync/src/index.ts")>(
          "/packages/state-sync/src/index.ts",
        ),
        modules.load<typeof import("../../packages/transport/src/index.ts")>(
          "/packages/transport/src/index.ts",
        ),
        modules.load<typeof import("../../packages/transport-web/src/client.ts")>(
          "/packages/transport-web/src/client.ts",
        ),
        modules.load<typeof import("../../packages/sqlite/src/index.ts")>(
          "/packages/sqlite/src/index.ts",
        ),
      ]);
    const [storage, sessions, digests, chatManager, presets, selection, chatTranscript, chatComposer, chatControl, chatQueue] = await Promise.all([
      modules.load<typeof import("../../packages/ui-storage/src/index.ts")>(
        "/packages/ui-storage/src/index.ts",
      ),
      modules.load<typeof import("../../packages/session-manager/src/ui/index.ts")>(
        "/packages/session-manager/src/ui/index.ts",
      ),
      modules.load<typeof import("../../packages/session-digest/src/ui.ts")>(
        "/packages/session-digest/src/ui.ts",
      ),
      modules.load<typeof import("../../packages/ui-chat-manager/src/index.ts")>(
        "/packages/ui-chat-manager/src/index.ts",
      ),
      modules.load<typeof import("../../packages/agent-preset/src/ui/index.ts")>("/packages/agent-preset/src/ui/index.ts"),
      modules.load<typeof import("../../packages/model-selection/src/ui/index.ts")>("/packages/model-selection/src/ui/index.ts"),
      modules.load<typeof import("../../packages/chat-transcript/src/ui.ts")>("/packages/chat-transcript/src/ui.ts"),
      modules.load<typeof import("../../packages/chat-composer/src/ui/index.ts")>("/packages/chat-composer/src/ui/index.ts"),
      modules.load<typeof import("../../packages/chat-control/src/ui.ts")>("/packages/chat-control/src/ui.ts"),
      modules.load<typeof import("../../packages/chat-queue/src/ui.ts")>("/packages/chat-queue/src/ui.ts"),
    ]);

    const runtime = web.createServerScope();
    const database = runtime.get(sqlite.SqliteService);
    const server = createServer();
    const gate = new mock.MockGate();
    const clients: ReturnType<typeof di.Scope.createRoot>[] = [];
    try {
      const provider = runtime.get(models.ModelProviderManager).createProviderScope("mock");
      provider.provide(
        (await modules.load<typeof import("../../packages/model-provider/src/index.ts")>("/packages/model-provider/src/index.ts")).ModelProvider,
        di.createDescriptor(mock.ScriptedMockLlmProvider, {
          models: [{ id: "mock" }, { id: "other" }],
          handler: async (ctx) => {
            if (ctx.callIndex > 0) return `answered by ${ctx.request.model}`;
            ctx.text("first");
            await ctx.flush();
            await gate.wait(ctx.signal);
            return " second";
          },
        }),
      );
      const ownerAuthority = await loadOwnerAuthority(modules);
      gateway.attachGateway(
        server,
        async () => runtime.get(transport.ServerTransport) as never,
        { authenticators: [{ authenticate: () => ({ surfaceId: "test", authority: ownerAuthority }) }] },
      );
      await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
      vi.stubGlobal("location", {
        protocol: "http:",
        host: `127.0.0.1:${(server.address() as AddressInfo).port}`,
      });

      // Each client owns its own WebSocket connection, like a separate browser.
      const connect = () => {
        const root = di.Scope.createRoot();
        clients.push(root);
        root.provideAll([
          webTransport.WebTransportConnection,
          [transport.TransportClient, webTransport.WebTransportClient],
          rpc.RpcClientService,
          stream.StreamClientService,
          stateSync.StateSyncClientService,
          storage.UiStorageService,
          sessions.UiSessionManagerService,
          digests.UiSessionDigestService,
          presets.UiAgentPresetService,
          selection.UiModelSelectionService,
          chatManager.UiChatManagerService,
        ]);
        root.setup(() => {
          const manager = root.get(chatManager.UiChatManagerService);
          const sessionManager = root.get(sessions.UiSessionManagerService);
          manager.hooks.setupChat.use(({ sessionId }, next) => {
            di.useServices([di.createDescriptor(chatComposer.UiComposerService, sessionId)]);
            di.useSetup(() => {
              const draft = di.trackSetupDependency(() => {
                const session = sessionManager.sessions.value.find((item) => item.id === sessionId);
                return !session || session.draft === true;
              });
              if (draft) return;
              di.useServices([
                chatControl.UiChatControlService,
                chatTranscript.UiChatTranscriptService,
                chatQueue.UiChatQueueService,
              ]);
              chatComposer.useComposerQueueDelivery();
            });
            next();
          });
        });
        return root;
      };
      const openChat = (root: ReturnType<typeof di.Scope.createRoot>, sessionId: string) => {
        const manager = root.get(chatManager.UiChatManagerService);
        const sessionScope = manager.scope(sessionId);
        const transcript = sessionScope.get(chatTranscript.UiChatTranscriptService);
        void transcript.loadHistory();
        return {
          isRunning: () => sessionScope.getOptional(chatControl.UiChatControlService)?.isRunning.value ?? false,
          composer: sessionScope.get(chatComposer.UiComposerService),
          transcript,
          selection: root.get(selection.UiModelSelectionService).forSession(sessionId),
        };
      };

      const owner = connect();
      const observer = connect();
      const sessionId = owner.get(sessions.UiSessionManagerService).create({ draft: true });
      for (const root of [owner, observer]) {
        await expect
          .poll(() => root.get(sessions.UiSessionManagerService).sessions.value.map(({ id }) => id))
          .toContain(sessionId);
      }

      const sender = openChat(owner, sessionId);
      const viewer = openChat(observer, sessionId);
      await sender.selection.ensureModels();
      sender.selection.model.value = "mock";
      await sender.composer.send([llm.TextBlock.create({ text: "Go" })]);

      const chatMessages = (service: typeof viewer) => service.transcript.messages.value
        .filter((message) => message instanceof llm.UserMessage || message instanceof llm.AssistantMessage);
      const assistant = (service: typeof viewer) => chatMessages(service)
        .findLast((message) => message instanceof llm.AssistantMessage);
      const textRows = (service: typeof viewer) => chatMessages(service)
        .map((message) => `${message instanceof llm.UserMessage ? "user" : "assistant"}:${llm.extractText(message.content)}`);
      await gate.arrived;
      for (const service of [sender, viewer]) {
        await expect.poll(() => service.isRunning()).toBe(true);
        await expect
          .poll(() => textRows(service))
          .toEqual(["user:Go", "assistant:first"]);
      }

      gate.release();
      for (const service of [sender, viewer]) {
        await expect.poll(() => service.isRunning()).toBe(false);
        await expect
          .poll(() => textRows(service))
          .toEqual(["user:Go", "assistant:first second"]);
      }

      // The session's model is session state too: a switch on one client is what the next run uses.
      viewer.selection.model.value = "other";
      await expect.poll(() => sender.selection.model.value).toBe("other");
      await sender.composer.send([llm.TextBlock.create({ text: "Again" })]);
      for (const service of [sender, viewer]) {
        await expect.poll(() => llm.extractText(assistant(service)?.content ?? [])).toBe("answered by other");
      }
    } finally {
      gate.release();
      for (const root of clients) root.dispose();
      await new Promise<void>((done) => server.close(() => done()));
      runtime.dispose();
      await database.close();
    }
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await modules.close();
  }
});
