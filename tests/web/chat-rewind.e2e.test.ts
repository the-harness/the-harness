import { brand } from "@harness/brand";
import type { ModelProviderId } from "@harness/model";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import type { AgentPresetId } from "../../packages/agent-preset/src/index.ts";
import type { MessageId } from "../../packages/llm/src/index.ts";
import type { WorkspaceId } from "../../packages/session-digest/src/types.ts";
import { createHarnessModules, type HarnessModules } from "../helpers/harness-modules.ts";
import { serverCalls } from "../helpers/server-calls.ts";
import { loadOwnerAuthority } from "../helpers/owner-authority.ts";
import { createOwnerMeta } from "../helpers/access.ts";

let modules: HarnessModules;
let ownerMeta: unknown;
let web: typeof import("../../apps/web/src/server/scope.ts");
let sessions: typeof import("../../packages/session-manager/src/index.ts");
let llm: typeof import("../../packages/llm/src/index.ts");
let transport: typeof import("../../packages/transport/src/index.ts");
let contextMod: typeof import("../../packages/context/src/index.ts");
let transcripts: typeof import("../../packages/chat-transcript/src/index.ts");
let loopMod: typeof import("../../packages/agent-loop/src/index.ts");
let controlMod: typeof import("../../packages/chat-control/src/index.ts");
let queueMod: typeof import("../../packages/chat-queue/src/index.ts");
let mockMod: typeof import("../../packages/mock-llm/src/index.ts");
let modelProviderMod: typeof import("../../packages/model-provider/src/index.ts");
let diMod: typeof import("../../packages/di/src/index.ts");
let rewindMod: typeof import("../../packages/chat-rewind/src/index.ts");
let acpMod: typeof import("../../packages/acp-coding-agent/src/index.ts");
let presetMod: typeof import("../../packages/agent-preset/src/index.ts");
let digestMod: typeof import("../../packages/session-digest/src/index.ts");
let digestTypesMod: typeof import("../../packages/session-digest/src/types.ts");
let sqliteMod: typeof import("../../packages/sqlite/src/index.ts");
let searchMod: typeof import("../../packages/session-search/src/index.ts");

beforeAll(async () => {
  modules = await createHarnessModules();
  ownerMeta = await createOwnerMeta(modules.load);
  [
    web,
    sessions,
    llm,
    transport,
    contextMod,
    transcripts,
    loopMod,
    controlMod,
    queueMod,
    mockMod,
    modelProviderMod,
    diMod,
    rewindMod,
    acpMod,
    presetMod,
    digestMod,
    digestTypesMod,
    sqliteMod,
    searchMod,
  ] = await Promise.all([
    modules.load<typeof import("../../apps/web/src/server/scope.ts")>(
      "/apps/web/src/server/scope.ts",
    ),
    modules.load<typeof import("../../packages/session-manager/src/index.ts")>(
      "/packages/session-manager/src/index.ts",
    ),
    modules.load<typeof import("../../packages/llm/src/index.ts")>("/packages/llm/src/index.ts"),
    modules.load<typeof import("../../packages/transport/src/index.ts")>(
      "/packages/transport/src/index.ts",
    ),
    modules.load<typeof import("../../packages/context/src/index.ts")>(
      "/packages/context/src/index.ts",
    ),
    modules.load<typeof import("../../packages/chat-transcript/src/index.ts")>(
      "/packages/chat-transcript/src/index.ts",
    ),
    modules.load<typeof import("../../packages/agent-loop/src/index.ts")>(
      "/packages/agent-loop/src/index.ts",
    ),
    modules.load<typeof import("../../packages/chat-control/src/index.ts")>(
      "/packages/chat-control/src/index.ts",
    ),
    modules.load<typeof import("../../packages/chat-queue/src/index.ts")>(
      "/packages/chat-queue/src/index.ts",
    ),
    modules.load<typeof import("../../packages/mock-llm/src/index.ts")>(
      "/packages/mock-llm/src/index.ts",
    ),
    modules.load<typeof import("../../packages/model-provider/src/index.ts")>(
      "/packages/model-provider/src/index.ts",
    ),
    modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
    modules.load<typeof import("../../packages/chat-rewind/src/index.ts")>(
      "/packages/chat-rewind/src/index.ts",
    ),
    modules.load<typeof import("../../packages/acp-coding-agent/src/index.ts")>(
      "/packages/acp-coding-agent/src/index.ts",
    ),
    modules.load<typeof import("../../packages/agent-preset/src/index.ts")>(
      "/packages/agent-preset/src/index.ts",
    ),
    modules.load<typeof import("../../packages/session-digest/src/index.ts")>(
      "/packages/session-digest/src/index.ts",
    ),
    modules.load<typeof import("../../packages/session-digest/src/types.ts")>(
      "/packages/session-digest/src/types.ts",
    ),
    modules.load<typeof import("../../packages/sqlite/src/index.ts")>(
      "/packages/sqlite/src/index.ts",
    ),
    modules.load<typeof import("../../packages/session-search/src/index.ts")>(
      "/packages/session-search/src/index.ts",
    ),
  ]);
}, 30_000);

afterAll(async () => {
  await modules.close();
});

describe("chat rewind e2e", () => {
  it("rewinds mid-conversation and to turn 0, reverts ContextState, and allows resend", async () => {
    vi.stubEnv("HARNESS_DATA_DIR", ":memory:");
    vi.stubEnv("HARNESS_SECRET_STORAGE_KEY_FILE", undefined);
    const stateField = contextMod.ContextState.defineField("test:rewind:stage", z.string());
    const root = web.createServerScope({ mockLlm: true });
    await root.ready();
    try {
      const mockScope = root.get(modelProviderMod.ModelProviderManager).providers.get("mock")!;
      mockScope.provide(
        modelProviderMod.ModelProvider,
        diMod.createDescriptor(mockMod.ScriptedMockLlmProvider, {
          providerId: brand<ModelProviderId>("mock"),
          models: [{ id: "mock-model", name: "Mock" }],
          handler: () => "fresh reply",
        }),
      );
      const manager = root.get(sessions.SessionManager);
      const sessionId = await manager.create();
      const sessionScope = manager.sessions.get(sessionId)!.scope;
      await sessionScope.ready();

      const context = sessionScope.get(contextMod.Context);
      const transcript = sessionScope.get(transcripts.ChatTranscriptService);
      const server = serverCalls(root.get(transport.ServerTransport), ownerMeta);

      const first = llm.UserMessage.create({
        id: brand<MessageId>("user-1"),
        content: [llm.TextBlock.create({ text: "first prompt" })],
      });
      const reply1 = llm.AssistantMessage.create({
        provider: "mock",
        model: "mock-model",
        content: [llm.TextBlock.create({ text: "first reply" })],
      });
      const second = llm.UserMessage.create({
        id: brand<MessageId>("user-2"),
        content: [
          llm.ImageBlock.create({ mimeType: "image/png", data: "aGVsbG8=" }),
          llm.TextBlock.create({ text: "second prompt" }),
        ],
      });
      const reply2 = llm.AssistantMessage.create({
        provider: "mock",
        model: "mock-model",
        content: [llm.TextBlock.create({ text: "second reply" })],
      });

      context.state.set(stateField, "after-turn-1");
      context.commit([first, reply1]);
      context.state.set(stateField, "after-turn-2");
      context.commit([second, reply2]);

      const result2 = (await server.handleCall("chatRewind.rewind", [sessionId], {
        messageId: second.id,
      })) as { readonly message: unknown };
      const restored2 = llm.Message.deserialize(result2.message as never);
      expect(restored2).toBeInstanceOf(llm.UserMessage);
      expect(restored2.id).toBe(second.id);
      expect(llm.extractText((restored2 as InstanceType<typeof llm.UserMessage>).content)).toBe(
        "second prompt",
      );
      expect(
        (restored2 as InstanceType<typeof llm.UserMessage>).content.some(
          (b) => b instanceof llm.ImageBlock,
        ),
      ).toBe(true);

      expect(context.length).toBe(2);
      expect(context.pending).toEqual([]);
      expect(context.state.get(stateField)).toBe("after-turn-1");
      const loadedAfterTurn2 = await transcript.loadMessages();
      expect(
        loadedAfterTurn2.entries.map(({ message }) => llm.Message.deserialize(message).id),
      ).toEqual([first.id, reply1.id]);

      // Rewind to the very first user message (index 0).
      const result1 = (await server.handleCall("chatRewind.rewind", [sessionId], {
        messageId: first.id,
      })) as { readonly message: unknown };
      const restored1 = llm.Message.deserialize(result1.message as never);
      expect(restored1.id).toBe(first.id);
      expect(context.length).toBe(0);
      expect(context.head).toBeNull();
      expect(context.pending).toEqual([]);
      expect(context.state.get(stateField)).toBeUndefined();

      // Resend a new prompt after rewinding to 0.
      const replacement = llm.UserMessage.create({
        id: brand<MessageId>("user-replacement"),
        content: [llm.TextBlock.create({ text: "fresh start" })],
      });
      context.pending.push(replacement);
      const loop = sessionScope.get(loopMod.AgentLoop);
      await expect.poll(() => loop.isRunning.value, { timeout: 5_000 }).toBe(false);
      await expect
        .poll(
          async () => {
            const { entries } = await transcript.loadMessages();
            return entries.map(({ message }) => llm.Message.deserialize(message));
          },
          { timeout: 5_000 },
        )
        .toEqual(
          expect.arrayContaining([
            expect.objectContaining({ id: replacement.id }),
            expect.any(llm.AssistantMessage),
          ]),
        );
    } finally {
      root.dispose();
      vi.unstubAllEnvs();
    }
  });

  it("auto-stops an active streaming run and clears queued messages on rewind", async () => {
    vi.stubEnv("HARNESS_DATA_DIR", ":memory:");
    vi.stubEnv("HARNESS_SECRET_STORAGE_KEY_FILE", undefined);
    const gate = new mockMod.MockGate();
    const root = web.createServerScope({ mockLlm: true });
    await root.ready();
    try {
      const providerManager = root.get(modelProviderMod.ModelProviderManager);
      const mockScope = providerManager.providers.get("mock")!;
      mockScope.provide(
        modelProviderMod.ModelProvider,
        diMod.createDescriptor(mockMod.ScriptedMockLlmProvider, {
          providerId: brand<ModelProviderId>("mock"),
          models: [{ id: "mock-model", name: "Mock" }],
          handler: async (ctx) => {
            ctx.text("streaming...");
            await ctx.flush();
            await gate.wait(ctx.signal);
            return "";
          },
        }),
      );

      const manager = root.get(sessions.SessionManager);
      const sessionId = await manager.create();
      const sessionScope = manager.sessions.get(sessionId)!.scope;
      await sessionScope.ready();

      const context = sessionScope.get(contextMod.Context);
      const control = sessionScope.get(controlMod.ChatControlService);
      const queue = sessionScope.get(queueMod.ChatQueueService);
      const transcript = sessionScope.get(transcripts.ChatTranscriptService);
      const server = serverCalls(root.get(transport.ServerTransport), ownerMeta);

      const prompt = llm.UserMessage.create({
        id: brand<MessageId>("running-prompt"),
        content: [llm.TextBlock.create({ text: "long running question" })],
      });
      const queued = llm.UserMessage.create({
        id: brand<MessageId>("queued-prompt"),
        content: [llm.TextBlock.create({ text: "queued follow-up" })],
      });

      context.pending.push(prompt);
      await gate.arrived;
      expect(control.isRunning.value).toBe(true);

      queue.queueHost.items.push(queued);
      expect(queue.queueHost.items).toHaveLength(1);

      const result = (await server.handleCall("chatRewind.rewind", [sessionId], {
        messageId: prompt.id,
      })) as { readonly message: unknown };
      const restored = llm.Message.deserialize(result.message as never);
      expect(restored.id).toBe(prompt.id);
      expect(control.isRunning.value).toBe(false);
      expect(queue.queueHost.items).toHaveLength(0);
      // Only the supplementary prompt sections seeded ahead of the prompt stay committed.
      const remaining = await Array.fromAsync(context.readBackward(), ({ message }) => message);
      expect(remaining.every((m) => !m.triggersStep)).toBe(true);
      expect(context.pending.some((m) => m instanceof llm.UserMessage)).toBe(false);
      expect(context.state.get(loopMod.StopField)).toBeUndefined();
      expect((await transcript.loadMessages()).entries).toEqual([]);
    } finally {
      gate.release();
      root.dispose();
      vi.unstubAllEnvs();
    }
  });

  it("rejects supplementary and unknown message IDs and omits ChatRewindService on ACP sessions", async () => {
    vi.stubEnv("HARNESS_DATA_DIR", ":memory:");
    vi.stubEnv("HARNESS_SECRET_STORAGE_KEY_FILE", undefined);
    const root = web.createServerScope({ mockLlm: true });
    await root.ready();
    try {
      const mockScope = root.get(modelProviderMod.ModelProviderManager).providers.get("mock")!;
      mockScope.provide(
        modelProviderMod.ModelProvider,
        diMod.createDescriptor(mockMod.ScriptedMockLlmProvider, {
          providerId: brand<ModelProviderId>("mock"),
          models: [{ id: "mock-model", name: "Mock" }],
          handler: () => "fresh reply",
        }),
      );
      const manager = root.get(sessions.SessionManager);
      const server = serverCalls(root.get(transport.ServerTransport), ownerMeta);

      const normalId = await manager.create();
      const normalScope = manager.sessions.get(normalId)!.scope;
      await normalScope.ready();
      expect(normalScope.getOptional(rewindMod.ChatRewindService)).toBeDefined();

      const context = normalScope.get(contextMod.Context);
      const supp = llm.UserMessage.create({
        id: brand<MessageId>("supp-msg"),
        content: [llm.TextBlock.create({ text: "internal reminder" })],
        triggersStep: false,
      });
      context.commit([supp]);

      await expect(
        server.handleCall("chatRewind.rewind", [normalId], { messageId: supp.id }),
      ).rejects.toThrow("The selected message is no longer available to rewind.");
      await expect(
        server.handleCall("chatRewind.rewind", [normalId], {
          messageId: brand<MessageId>("does-not-exist"),
        }),
      ).rejects.toThrow("The selected message is no longer available to rewind.");

      const acpPresetId = brand<AgentPresetId>("test-acp");
      root.run(() => {
        root.get(presetMod.AgentPresetRegistry).usePreset(
          acpMod.AcpAgentPreset.create({
            id: acpPresetId,
            name: "Test ACP",
            command: "true",
          }),
        );
      });
      const acpSessionId = brand<typeof normalId>(crypto.randomUUID());
      root
        .get(digestMod.SessionDigestStore)
        .get(acpSessionId)
        .set(presetMod.sessionPresetField, root.get(presetMod.AgentPresetRegistry).presets.get(acpPresetId)!);
      await manager.create({ id: acpSessionId });
      const acpScope = manager.sessions.get(acpSessionId)!.scope;
      await acpScope.ready();

      expect(acpScope.getOptional(rewindMod.ChatRewindService)).toBeUndefined();
      await expect(
        server.handleCall("chatRewind.rewind", [acpSessionId], {
          messageId: brand<MessageId>("any-id"),
        }),
      ).rejects.toThrow();
    } finally {
      root.dispose();
      vi.unstubAllEnvs();
    }
  });

  it("syncs session search index and persists rewound history across SQLite reload", async () => {
    const artifacts = join(process.cwd(), "temp", "artifacts");
    mkdirSync(artifacts, { recursive: true });
    const dataDir = mkdtempSync(join(artifacts, "chat-rewind-persist-"));
    vi.stubEnv("HARNESS_DATA_DIR", dataDir);
    vi.stubEnv("HARNESS_SECRET_STORAGE_KEY_FILE", undefined);
    try {
      let sessionId: ReturnType<typeof brand<string>>;
      const msg1 = llm.UserMessage.create({
        id: brand<MessageId>("keep-msg"),
        content: [llm.TextBlock.create({ text: "alpha_persist_keyword" })],
      });
      const msg2 = llm.UserMessage.create({
        id: brand<MessageId>("drop-msg"),
        content: [llm.TextBlock.create({ text: "beta_rewound_keyword" })],
      });
      const reply = (text: string) =>
        llm.AssistantMessage.create({
          provider: "mock",
          model: "mock-model",
          content: [llm.TextBlock.create({ text })],
        });
      const reply1 = reply("kept reply");

      const first = web.createServerScope({ mockLlm: true });
      await first.ready();
      const firstDb = first.get(sqliteMod.SqliteService);
      try {
        const manager = first.get(sessions.SessionManager);
        sessionId = await manager.create();
        const sessionScope = manager.sessions.get(sessionId)!.scope;
        await sessionScope.ready();

        const context = sessionScope.get(contextMod.Context);
        context.commit([msg1, reply1]);
        context.commit([msg2, reply("dropped reply")]);
        await firstDb.flush();

        const search = first.get(searchMod.SessionSearchService);
        await search.syncSession(sessionId);
        await firstDb.flush();

        const beforeRewind = await search.searchSessionsPage({
          query: "beta_rewound_keyword",
          scope: { sessionIds: [sessionId] },
        });
        expect(beforeRewind.items).toHaveLength(1);

        const server = serverCalls(first.get(transport.ServerTransport), ownerMeta);
        await server.handleCall("chatRewind.rewind", [sessionId], { messageId: msg2.id });
        await firstDb.flush();
        await search.syncSession(sessionId);
        await firstDb.flush();

        const dropped = await search.searchSessionsPage({
          query: "beta_rewound_keyword",
          scope: { sessionIds: [sessionId] },
        });
        expect(dropped.items).toHaveLength(0);

        const kept = await search.searchSessionsPage({
          query: "alpha_persist_keyword",
          scope: { sessionIds: [sessionId] },
        });
        expect(kept.items).toHaveLength(1);
      } finally {
        await firstDb.close();
        first.dispose();
      }

      const second = web.createServerScope({ mockLlm: true });
      await second.ready();
      const secondDb = second.get(sqliteMod.SqliteService);
      try {
        const manager = second.get(sessions.SessionManager);
        if (!manager.sessions.has(sessionId!)) {
          await manager.create({ id: sessionId! });
        }
        const sessionScope = manager.sessions.get(sessionId!)!.scope;
        await sessionScope.ready();
        const context = sessionScope.get(contextMod.Context);
        const entries = (await Array.fromAsync(context.readBackward())).reverse();
        expect(entries.map(({ message }) => message.id)).toEqual([msg1.id, reply1.id]);
        expect(context.pending).toEqual([]);
      } finally {
        await secondDb.close();
        second.dispose();
      }
    } finally {
      vi.unstubAllEnvs();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("rewinds a pending uncommitted user message without touching the transcript page", async () => {
    vi.stubEnv("HARNESS_DATA_DIR", ":memory:");
    vi.stubEnv("HARNESS_SECRET_STORAGE_KEY_FILE", undefined);
    const root = web.createServerScope({ mockLlm: true });
    await root.ready();
    try {
      const manager = root.get(sessions.SessionManager);
      const sessionId = await manager.create();
      const sessionScope = manager.sessions.get(sessionId)!.scope;
      await sessionScope.ready();

      const context = sessionScope.get(contextMod.Context);
      const transcript = sessionScope.get(transcripts.ChatTranscriptService);
      const server = serverCalls(root.get(transport.ServerTransport), ownerMeta);

      const committed = llm.UserMessage.create({
        id: brand<MessageId>("committed-1"),
        content: [llm.TextBlock.create({ text: "already committed" })],
      });
      const pending = llm.UserMessage.create({
        id: brand<MessageId>("pending-1"),
        content: [llm.TextBlock.create({ text: "uncommitted draft" })],
      });
      context.commit([committed]);
      context.pending.push(pending);
      context.state.set(loopMod.StopField, llm.UnknownErrorInfo.create({ message: "stop auto-send" }));
      const headBefore = context.head;

      const result = (await server.handleCall("chatRewind.rewind", [sessionId], {
        messageId: pending.id,
      })) as { readonly message: unknown };
      expect(llm.Message.deserialize(result.message as never).id).toBe(pending.id);
      expect(context.head).toBe(headBefore);
      expect(context.length).toBe(1);
      expect(context.pending).toEqual([]);
      // The pending draft never entered the committed timeline, so the transcript page is unchanged.
      const after = await transcript.loadMessages();
      expect(after.entries.map(({ message }) => llm.Message.deserialize(message).id)).toEqual([
        committed.id,
      ]);
    } finally {
      root.dispose();
      vi.unstubAllEnvs();
    }
  });

  it("syncs rewind availability, populates composer draft, refreshes transcript, and hides rewind on ACP over WebSocket", async () => {
    vi.stubEnv("HARNESS_DATA_DIR", ":memory:");
    vi.stubEnv("HARNESS_SECRET_STORAGE_KEY_FILE", undefined);
    const [
      rpcMod,
      streamMod,
      stateSyncMod,
      gatewayMod,
      webTransportMod,
      uiStorageMod,
      uiSessionsMod,
      uiDigestsMod,
      uiPresetsMod,
      uiSelectionMod,
      uiChatManagerMod,
      uiNotificationsMod,
      uiComposerMod,
      uiRewindMod,
      uiRewindWorkbenchMod,
      uiTranscriptMod,
      uiControlMod,
    ] = await Promise.all([
      modules.load<typeof import("../../packages/rpc/src/index.ts")>("/packages/rpc/src/index.ts"),
      modules.load<typeof import("../../packages/stream/src/index.ts")>(
        "/packages/stream/src/index.ts",
      ),
      modules.load<typeof import("../../packages/state-sync/src/index.ts")>(
        "/packages/state-sync/src/index.ts",
      ),
      modules.load<typeof import("../../packages/gateway/src/web.ts")>(
        "/packages/gateway/src/web.ts",
      ),
      modules.load<typeof import("../../packages/transport-web/src/client.ts")>(
        "/packages/transport-web/src/client.ts",
      ),
      modules.load<typeof import("../../packages/ui-storage/src/index.ts")>(
        "/packages/ui-storage/src/index.ts",
      ),
      modules.load<typeof import("../../packages/session-manager/src/ui/index.ts")>(
        "/packages/session-manager/src/ui/index.ts",
      ),
      modules.load<typeof import("../../packages/session-digest/src/ui.ts")>(
        "/packages/session-digest/src/ui.ts",
      ),
      modules.load<typeof import("../../packages/agent-preset/src/ui/index.ts")>(
        "/packages/agent-preset/src/ui/index.ts",
      ),
      modules.load<typeof import("../../packages/model-selection/src/ui/index.ts")>(
        "/packages/model-selection/src/ui/index.ts",
      ),
      modules.load<typeof import("../../packages/ui-chat-manager/src/index.ts")>(
        "/packages/ui-chat-manager/src/index.ts",
      ),
      modules.load<typeof import("../../packages/ui-notifications/src/index.ts")>(
        "/packages/ui-notifications/src/index.ts",
      ),
      modules.load<typeof import("../../packages/chat-composer/src/ui/index.ts")>(
        "/packages/chat-composer/src/ui/index.ts",
      ),
      modules.load<typeof import("../../packages/chat-rewind/src/ui/index.ts")>(
        "/packages/chat-rewind/src/ui/index.ts",
      ),
      modules.load<typeof import("../../packages/chat-rewind/src/ui/workbench.ts")>(
        "/packages/chat-rewind/src/ui/workbench.ts",
      ),
      modules.load<typeof import("../../packages/chat-transcript/src/ui.ts")>(
        "/packages/chat-transcript/src/ui.ts",
      ),
      modules.load<typeof import("../../packages/chat-control/src/ui.ts")>(
        "/packages/chat-control/src/ui.ts",
      ),
    ]);

    const root = web.createServerScope({ mockLlm: true });
    await root.ready();
    const httpServer = createServer();
    const ownerAuthority = await loadOwnerAuthority(modules);
    gatewayMod.attachGateway(
      httpServer,
      async () => root.get(transport.ServerTransport) as never,
      { authenticators: [{ authenticate: () => ({ surfaceId: "test", authority: ownerAuthority }) }] },
    );
    const clientScopes: Array<{ dispose(): void }> = [];
    try {
      await new Promise<void>((done) => httpServer.listen(0, "127.0.0.1", done));
      const { port } = httpServer.address() as AddressInfo;
      vi.stubGlobal("location", { protocol: "http:", host: `127.0.0.1:${port}` });

      const manager = root.get(sessions.SessionManager);
      const normalId = await manager.create();
      const normalScope = manager.sessions.get(normalId)!.scope;
      await normalScope.ready();

      const first = llm.UserMessage.create({
        id: brand<MessageId>("ws-user-1"),
        content: [llm.TextBlock.create({ text: "keep this" })],
      });
      const second = llm.UserMessage.create({
        id: brand<MessageId>("ws-user-2"),
        content: [
          llm.ImageBlock.create({ mimeType: "image/png", data: "aGVsbG8=" }),
          llm.TextBlock.create({ text: "edit this" }),
        ],
      });
      normalScope.get(contextMod.Context).commit([first, second]);

      // ACP session
      const acpPresetId = brand<AgentPresetId>("ws-acp");
      root.run(() => {
        root.get(presetMod.AgentPresetRegistry).usePreset(
          acpMod.AcpAgentPreset.create({
            id: acpPresetId,
            name: "WS ACP",
            command: "true",
          }),
        );
      });
      const acpId = brand<typeof normalId>(crypto.randomUUID());
      root
        .get(digestMod.SessionDigestStore)
        .get(acpId)
        .set(presetMod.sessionPresetField, root.get(presetMod.AgentPresetRegistry).presets.get(acpPresetId)!);
      await manager.create({ id: acpId });
      await manager.sessions.get(acpId)!.scope.ready();

      const clientRoot = diMod.Scope.createRoot();
      clientScopes.push(clientRoot);
      clientRoot.provideAll([
        webTransportMod.WebTransportConnection,
        [transport.TransportClient, webTransportMod.WebTransportClient],
        rpcMod.RpcClientService,
        streamMod.StreamClientService,
        stateSyncMod.StateSyncClientService,
        uiStorageMod.UiStorageService,
        uiSessionsMod.UiSessionManagerService,
        uiDigestsMod.UiSessionDigestService,
        uiPresetsMod.UiAgentPresetService,
        uiSelectionMod.UiModelSelectionService,
        uiChatManagerMod.UiChatManagerService,
        uiNotificationsMod.UiNotificationService,
        uiRewindMod.UiChatRewindService,
      ]);
      clientRoot.setup(() => {
        clientRoot.get(uiChatManagerMod.UiChatManagerService).hooks.setupChat.use((chat, next) => {
          diMod.useServices([
            uiControlMod.UiChatControlService,
            uiTranscriptMod.UiChatTranscriptService,
            diMod.createDescriptor(uiComposerMod.UiComposerService, chat.sessionId),
          ]);
          next(chat);
        });
        uiRewindWorkbenchMod.useChatRewindChatSetup();
      });
      await clientRoot.ready();
      const uiRewind = clientRoot.get(uiRewindMod.UiChatRewindService);
      const chatManager = clientRoot.get(uiChatManagerMod.UiChatManagerService);

      const normalChat = chatManager.scope(normalId);
      const acpChat = chatManager.scope(acpId);
      void acpChat;

      await expect.poll(() => uiRewind.isEnabled(normalId), { timeout: 2_000 }).toBe(true);
      expect(uiRewind.isEnabled(acpId)).toBe(false);
      expect(
        uiRewind.buildPromptMenuItems({ sessionId: normalId, message: second }, []).map((i) => i.id),
      ).toEqual(["rewind"]);
      expect(
        uiRewind.buildPromptMenuItems({ sessionId: acpId, message: second }, []).map((i) => i.id),
      ).toEqual([]);

      const uiTranscript = normalChat.get(uiTranscriptMod.UiChatTranscriptService);
      await uiTranscript.loadHistory();
      await expect
        .poll(() => uiTranscript.messages.value.map((m) => m.id), { timeout: 2_000 })
        .toEqual([first.id, second.id]);

      expect(await uiRewind.rewind(normalId, { messageId: second.id })).toBe(true);

      const draft = normalChat.get(uiComposerMod.UiComposerService).draft.value;
      expect(llm.extractText(draft)).toBe("edit this");
      expect(draft.some((b) => b instanceof llm.ImageBlock)).toBe(true);
      await expect
        .poll(() => uiTranscript.messages.value.map((m) => m.id), { timeout: 2_000 })
        .toEqual([first.id]);
    } finally {
      for (const s of clientScopes) s.dispose();
      await new Promise<void>((done) => httpServer.close(() => done()));
      root.dispose();
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });
});
