import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { expect, it, vi } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";
import { loadOwnerAuthority } from "../helpers/owner-authority.ts";

const extensionSource = String.raw`
const v = require('vscode');
exports.activate = context => {
  const info = {id:'participant-model',name:'Participant model',family:'test',version:'1',maxInputTokens:2048,maxOutputTokens:128,capabilities:{}};
  context.subscriptions.push(v.lm.registerLanguageModelChatProvider('participant-fixture', {
    provideLanguageModelChatInformation: () => [info],
    provideTokenCount: (_model, value) => String(value).length,
    provideLanguageModelChatResponse: (model,messages,options,progress) => {
      if(model!==info) throw new Error('Model provider identity lost');
      progress.report(new v.LanguageModelTextPart('model:' + messages[0].content[0].value));
    }
  }));
  context.subscriptions.push(v.chat.createChatParticipant('fixture.chat', () => {
    throw new Error('Disabled chat participant was invoked');
  }));
};
`;

it(
  "lists extension models without creating presets for disabled Chat participants",
  { timeout: 60_000 },
  async () => {
    const root = mkdtempSync(join(process.cwd(), "temp/artifacts/chat-consumer-"));
    const installed = join(root, "extensions/probe");
    mkdirSync(installed, { recursive: true });
    writeFileSync(
      join(installed, "package.json"),
      JSON.stringify({
        publisher: "fixture",
        name: "chat",
        version: "1.0.0",
        main: "extension.cjs",
        activationEvents: ["onStartup"],
        contributes: {
          chatParticipants: [
            {
              id: "fixture.chat",
              name: "fixture",
              fullName: "Fixture Chat",
              description: "Actual participant",
              commands: [{ name: "explain", description: "Explain" }],
            },
          ],
        },
      }),
    );
    writeFileSync(join(installed, "extension.cjs"), extensionSource);
    const modules = await createHarnessModules();
    const [
      di,
      rpc,
      stream,
      state,
      transport,
      webTransport,
      gateway,
      sqlite,
      secretStorage,
      llm,
      providers,
      presets,
      sessions,
      sessionList,
      workspaces,
      images,
      linkedTree,
      chat,
      contract,
      mcp,
      hostModule,
    ] = await Promise.all([
      modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
      modules.load<typeof import("../../packages/rpc/src/index.ts")>("/packages/rpc/src/index.ts"),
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
      modules.load<typeof import("../../packages/gateway/src/web.ts")>(
        "/packages/gateway/src/web.ts",
      ),
      modules.load<typeof import("../../packages/sqlite/src/index.ts")>(
        "/packages/sqlite/src/index.ts",
      ),
      modules.load<typeof import("../../packages/secret-storage/src/index.ts")>(
        "/packages/secret-storage/src/index.ts",
      ),
      modules.load<typeof import("../../packages/llm/src/index.ts")>("/packages/llm/src/index.ts"),
      modules.load<typeof import("../../packages/model-provider/src/index.ts")>(
        "/packages/model-provider/src/index.ts",
      ),
      modules.load<typeof import("../../packages/agent-preset/src/index.ts")>(
        "/packages/agent-preset/src/index.ts",
      ),
      modules.load<typeof import("../../packages/session-manager/src/index.ts")>(
        "/packages/session-manager/src/index.ts",
      ),
      modules.load<typeof import("../../packages/workspace-catalog/src/index.ts")>(
        "/packages/workspace-catalog/src/index.ts",
      ),
      modules.load<typeof import("../../packages/image-storage/src/index.ts")>(
        "/packages/image-storage/src/index.ts",
      ),
      modules.load<typeof import("../../packages/linked-tree/src/index.ts")>(
        "/packages/linked-tree/src/index.ts",
      ),
      modules.load<typeof import("../../packages/chat-control/src/index.ts")>(
        "/packages/chat-control/src/index.ts",
      ),
      modules.load<typeof import("../../packages/chat-control/src/contract.ts")>(
        "/packages/chat-control/src/contract.ts",
      ),
      modules.load<typeof import("../../packages/mcp/src/index.ts")>("/packages/mcp/src/index.ts"),
      modules.load<typeof import("../../packages/vscode-ext-host/src/index.ts")>(
        "/packages/vscode-ext-host/src/index.ts",
      ),
    ]);
    const sessionSetups = await modules.load<typeof import("../../packages/session-manager/src/setups.ts")>(
      "/packages/session-manager/src/setups.ts",
    );
    const digestSetups = await modules.load<typeof import("../../packages/session-digest/src/setups.ts")>(
      "/packages/session-digest/src/setups.ts",
    );
    const hostSetups = await modules.load<typeof import("../../packages/vscode-ext-host/src/setups.ts")>(
      "/packages/vscode-ext-host/src/setups.ts",
    );
    const presetSetups = await modules.load<typeof import("../../packages/agent-preset/src/setups.ts")>(
      "/packages/agent-preset/src/setups.ts",
    );
    const instructionsMod = await modules.load<typeof import("../../packages/session-instructions/src/index.ts")>(
      "/packages/session-instructions/src/index.ts",
    );
    const instructionsSetups = await modules.load<typeof import("../../packages/session-instructions/src/setups.ts")>(
      "/packages/session-instructions/src/setups.ts",
    );
    const chatControl = await modules.load<typeof import("../../packages/chat-control/src/index.ts")>(
      "/packages/chat-control/src/index.ts",
    );
    const chatControlSetups = await modules.load<typeof import("../../packages/chat-control/src/setups.ts")>(
      "/packages/chat-control/src/setups.ts",
    );
    const chatTranscript = await modules.load<typeof import("../../packages/chat-transcript/src/index.ts")>(
      "/packages/chat-transcript/src/index.ts",
    );
    const chatTranscriptSetups = await modules.load<typeof import("../../packages/chat-transcript/src/setups.ts")>(
      "/packages/chat-transcript/src/setups.ts",
    );
    const chatTypes = await modules.load<typeof import("../../packages/session-digest/src/types.ts")>(
      "/packages/session-digest/src/types.ts",
    );
    const digestMod = await modules.load<typeof import("../../packages/session-digest/src/index.ts")>(
      "/packages/session-digest/src/index.ts",
    );
    const cwdMod = await modules.load<typeof import("../../packages/cwd/src/index.ts")>(
      "/packages/cwd/src/index.ts",
    );
    const modelSelMod = await modules.load<typeof import("../../packages/model-selection/src/index.ts")>(
      "/packages/model-selection/src/index.ts",
    );
    const skillsMod = await modules.load<typeof import("../../packages/skills/src/index.ts")>(
      "/packages/skills/src/index.ts",
    );
    const slashMod = await modules.load<typeof import("../../packages/slash-commands/src/index.ts")>(
      "/packages/slash-commands/src/index.ts",
    );
    const toolCallMod = await modules.load<typeof import("../../packages/tool-call/src/index.ts")>(
      "/packages/tool-call/src/index.ts",
    );
    const statusMod = await modules.load<typeof import("../../packages/session-status/src/index.ts")>(
      "/packages/session-status/src/index.ts",
    );
    const statusSetups = await modules.load<typeof import("../../packages/session-status/src/setups.ts")>(
      "/packages/session-status/src/setups.ts",
    );
    const contextMod = await modules.load<typeof import("../../packages/context/src/index.ts")>(
      "/packages/context/src/index.ts",
    );
    const contextSizeMod = await modules.load<typeof import("../../packages/context-size/src/index.ts")>(
      "/packages/context-size/src/index.ts",
    );
    const piCompactionMod = await modules.load<typeof import("../../packages/pi-compaction/src/index.ts")>(
      "/packages/pi-compaction/src/index.ts",
    );
    const agentsMdMod = await modules.load<typeof import("../../packages/agents-md/src/index.ts")>(
      "/packages/agents-md/src/index.ts",
    );
    const agentLoopMod = await modules.load<typeof import("../../packages/agent-loop/src/index.ts")>(
      "/packages/agent-loop/src/index.ts",
    );
    const agentLoopSetups = await modules.load<typeof import("../../packages/agent-loop/src/setups.ts")>(
      "/packages/agent-loop/src/setups.ts",
    );
    const contextInjMod = await modules.load<typeof import("../../packages/context-injection/src/index.ts")>(
      "/packages/context-injection/src/index.ts",
    );
    const contextInjSetups = await modules.load<typeof import("../../packages/context-injection/src/setups.ts")>(
      "/packages/context-injection/src/setups.ts",
    );
    const llmRetrySetups = await modules.load<typeof import("../../packages/llm-retry/src/setups.ts")>(
      "/packages/llm-retry/src/setups.ts",
    );
    const scope = di.Scope.createRoot();
    scope.provideAll([
      [transport.ServerTransport, transport.RootServerTransport],
      rpc.RpcServerService,
      stream.StreamServerService,
      state.StateSyncServerService,
      di.createDescriptor(sqlite.SqliteService, { path: join(root, "chat.db") }),
      di.createDescriptor(secretStorage.SecretStorageService, { profileId: "fixture" }),
      (await modules.load<typeof import("../../packages/model-provider/src/index.ts")>(
        "/packages/model-provider/src/index.ts",
      )).ModelProviderManager,
      providers.ModelProviderManager,
      presets.AgentPresetRegistry,
      sessions.SessionManager,
      workspaces.WorkspaceCatalog,
      instructionsMod.SessionInstructionsService,
      images.ImageStorageService,
      linkedTree.LinkedTree,
      mcp.McpService,
      hostModule.ExtensionHostService,
    ]);
    scope.setup(() => {
      const digestStore = di.optionalInject(digestMod.SessionDigestStore);
      const wsCatalog = di.inject(workspaces.WorkspaceCatalog);
      di.inject(sessions.SessionManager).hooks.setup.use(({ id }, next) => {
        const cwd = wsCatalog
          .resolve(digestStore?.digests.get(id)?.get(chatTypes.sessionWorkspaceIdField))
          ?.executors[0]?.folders[0]?.path.trim();
        di.useServices([
          di.createDescriptor(cwdMod.CwdService, cwd || undefined),
          di.createDescriptor(digestMod.SessionDigestService, { id }),
          modelSelMod.ModelSelectionService,
          skillsMod.SkillsService,
          slashMod.SlashCommandRegistry,
          toolCallMod.ToolCallService,
          statusMod.SessionStatusService,
        ]);
        next();
      });
      presetSetups.useAgentPresetPrepareHook();
      di.inject(sessions.SessionManager).hooks.setup.use(({ id }, next) => {
        di.useSetup(() => {
          const sessionInfo = di.trackSetupDependency(() => di.inject(sessions.SessionManager).sessions.get(id));
          if (!sessionInfo || sessionInfo.draft) return;
          di.useServices([
            contextMod.Context,
            contextSizeMod.ContextSizeService,
            piCompactionMod.PiCompactionService,
            agentsMdMod.AgentsMdService,
            agentLoopMod.AgentLoop,
            chatControl.ChatControlService,
            chatTranscript.ChatTranscriptService,
            contextInjMod.ContextInjectionService,
          ]);
          chatTranscriptSetups.useChatTranscriptRpcHandlers();
          chatTranscriptSetups.useChatTranscriptStreamHandlers();
          agentLoopSetups.useAgentLoop();
          llmRetrySetups.useAgentLoopRetryOutputHook();
          chatControlSetups.useChatControlRetryErrorHook();
          chatControlSetups.useChatControlStreamChunkHook();
          chatControlSetups.useChatControlOutputHook();
          chatControlSetups.useChatControlErrorHook();
          chatControlSetups.useChatControlRunWatch();
          chatTranscriptSetups.useChatTranscriptStreamChunkHook();
          chatTranscriptSetups.useChatTranscriptOutputHook();
          statusSetups.useSessionStatusHook();
          contextInjSetups.useContextInjectionSeedHook();
          contextInjSetups.useContextInjectionUpdateHook();
          chatControlSetups.useChatControlStateSyncHandlers();
          chatControlSetups.useChatControlRpcHandlers();
          instructionsSetups.useSessionInstructionsSource();
          presetSetups.useAgentPresetSetup();
        });
        next();
      });
      sessionSetups.useSessionsStateSyncHandlers();
      sessionSetups.useSessionsRpcHandlers();
      sessionSetups.useSessionTransportSetupHook();
      digestSetups.useSessionDigestStateSyncHandlers();
      digestSetups.useSessionDigestRpcHandlers();
      digestSetups.useSessionDigestRemoveHook();
      hostSetups.useExtHostStateSyncHandlers();
      hostSetups.useExtHostLanguageModels();
      hostSetups.useExtHostRpcHandlers();
      hostSetups.useExtHostStreamHandlers();
    });
    const host = scope.get(hostModule.ExtensionHostService);
    const sessionManager = scope.get(sessions.SessionManager);
    const { OsFsPath } = await harness.load<typeof import("../../packages/fs/src/index.ts")>(
      "/packages/fs/src/index.ts",
    );
    scope
      .get(workspaces.WorkspaceCatalog)
      .host.items.splice(0, 1, {
        id: "test" as never,
        name: "test",
        executors: [{ folders: [OsFsPath.create({ harnessId: "local" as never, path: root })] }],
      });
    await sessionManager.create({ id: "conversation" });
    const errors: string[] = [];
    const off = host.onMainThreadCall((_session, method, _args, requestId) => {
      let value: unknown;
      if (["commands.register", "commands.unregister", "auth.unregisterSession"].includes(method))
        value = undefined;
      else if (method === "memento.load") value = {};
      else {
        errors.push(method);
        host.resolveMainCall(requestId!, undefined, `Unexpected main call: ${method}`);
        return;
      }
      host.resolveMainCall(requestId!, value);
    });
    const server = createServer();
    const ownerAuthority = await loadOwnerAuthority(modules);
    gateway.attachGateway(
      server,
      async () => scope.get(transport.ServerTransport) as never,
      { authenticators: [{ authenticate: () => ({ surfaceId: "test", authority: ownerAuthority }) }] },
    );
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    vi.stubGlobal("location", {
      protocol: "http:",
      host: `127.0.0.1:${(server.address() as { port: number }).port}`,
    });
    const client = di.Scope.createRoot();
    client.provideAll([
      webTransport.WebTransportConnection,
      [
        transport.TransportClient,
        di.createDescriptor(webTransport.WebTransportClient, ["conversation"]),
      ],
      rpc.RpcClientService,
    ]);
    const api = client.run(() => client.get(rpc.RpcClientService).use(contract.ChatControlRpcContract));
    try {
      await host.scanExtensions(join(root, "extensions"));
      await host.startSession("runtime", [root], { storageRoot: join(root, "storage") });
      await host.activateByEvent("runtime", "onStartup");
      await vi.waitFor(async () =>
        expect((await api.listModels()).some((model) => model.id === "participant-model")).toBe(
          true,
        ),
      );
      expect(await api.listPresets()).toEqual([]);
      sessionManager.sessions.get("conversation")?.scope!.get(chat.ChatControlService);
      expect(sessionManager.sessions.get("conversation")?.scope).toBeDefined();
      sessionManager.remove("conversation");
      await vi.waitFor(() => expect(sessionManager.sessions.get("conversation")?.scope).toBeUndefined());
      expect(errors).toEqual([]);
    } finally {
      await host.stopSession("runtime");
      off();
      client.dispose();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      vi.unstubAllGlobals();
      await scope.get(mcp.McpService).dispose();
      await scope.get(sqlite.SqliteService).flush();
      scope.dispose();
      await modules.close();
    }
  },
);
