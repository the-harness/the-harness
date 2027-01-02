import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { expect, it, vi } from "vite-plus/test";
import { createTempDir } from "../helpers/test-lifecycle.ts";
import * as access from "../../packages/access/src/index.ts";
import * as agentLoopMod from "../../packages/agent-loop/src/index.ts";
import * as agentLoopSetups from "../../packages/agent-loop/src/setups.ts";
import * as presets from "../../packages/agent-preset/src/index.ts";
import * as presetSetups from "../../packages/agent-preset/src/setups.ts";
import * as agentsMdMod from "../../packages/agents-md/src/index.ts";
import * as contract from "../../packages/chat-control/src/contract.ts";
import * as chatControl from "../../packages/chat-control/src/index.ts";
import * as chatControlSetups from "../../packages/chat-control/src/setups.ts";
import * as chatTranscript from "../../packages/chat-transcript/src/index.ts";
import * as chatTranscriptSetups from "../../packages/chat-transcript/src/setups.ts";
import * as contextMod from "../../packages/context/src/index.ts";
import * as contextInjMod from "../../packages/context-injection/src/index.ts";
import * as contextInjSetups from "../../packages/context-injection/src/setups.ts";
import * as contextSizeMod from "../../packages/context-size/src/index.ts";
import * as cwdMod from "../../packages/cwd/src/index.ts";
import * as di from "../../packages/di/src/index.ts";
import { OsFsPath } from "../../packages/fs/src/index.ts";
import * as gateway from "../../packages/gateway/src/web.ts";
import * as images from "../../packages/image-storage/src/index.ts";
import * as linkedTree from "../../packages/linked-tree/src/index.ts";
import * as llmRetrySetups from "../../packages/llm-retry/src/setups.ts";
import * as mcp from "../../packages/mcp/src/index.ts";
import * as providers from "../../packages/model-provider/src/index.ts";
import * as modelSelMod from "../../packages/model-selection/src/index.ts";
import * as piCompactionMod from "../../packages/pi-compaction/src/index.ts";
import * as rpc from "../../packages/rpc/src/index.ts";
import * as secretStorage from "../../packages/secret-storage/src/index.ts";
import * as digestMod from "../../packages/session-digest/src/index.ts";
import * as digestSetups from "../../packages/session-digest/src/setups.ts";
import * as chatTypes from "../../packages/session-digest/src/types.ts";
import * as instructionsMod from "../../packages/session-instructions/src/index.ts";
import * as instructionsSetups from "../../packages/session-instructions/src/setups.ts";
import * as sessions from "../../packages/session-manager/src/index.ts";
import * as sessionSetups from "../../packages/session-manager/src/setups.ts";
import * as statusMod from "../../packages/session-status/src/index.ts";
import * as statusSetups from "../../packages/session-status/src/setups.ts";
import * as skillsMod from "../../packages/skills/src/index.ts";
import * as slashMod from "../../packages/slash-commands/src/index.ts";
import * as sqlite from "../../packages/sqlite/src/index.ts";
import * as state from "../../packages/state-sync/src/index.ts";
import * as stream from "../../packages/stream/src/index.ts";
import * as toolCallMod from "../../packages/tool-call/src/index.ts";
import * as transport from "../../packages/transport/src/index.ts";
import * as webTransport from "../../packages/transport-web/src/client.ts";
import * as hostModule from "../../packages/vscode-ext-host/src/index.ts";
import * as hostSetups from "../../packages/vscode-ext-host/src/setups.ts";
import * as workspaces from "../../packages/workspace-catalog/src/index.ts";
import * as modelInputModule from "../../packages/model-input/src/index.ts";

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
    const root = createTempDir("chat-consumer-");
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
    const scope = di.Scope.createRoot();
    scope.provideAll([
      [transport.ServerTransport, transport.RootServerTransport],
      rpc.RpcServerService,
      stream.StreamServerService,
      state.StateSyncServerService,
      di.createDescriptor(sqlite.SqliteService, { path: join(root, "chat.db") }),
      di.createDescriptor(secretStorage.SecretStorageService, { profileId: "fixture" }),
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
            modelInputModule.ModelInput, agentLoopMod.AgentLoop,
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
    const ownerAuthority = access.AccessAuthority.full(access.OwnerAccessPrincipal.create());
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
      sessionManager.sessions.get("conversation")?.scope!.get(chatControl.ChatControlService);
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
    }
  },
);
