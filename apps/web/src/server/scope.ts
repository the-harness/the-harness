import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { AccessTokenService } from "@harness/access-token";
import { AgentLoop } from "@harness/agent-loop";
import { useAgentLoop } from "@harness/agent-loop/setups";
import { AgentPresetRegistry } from "@harness/agent-preset";
import { AgentsMdService } from "@harness/agents-md";
import { useChatComposerDraftRpcHandlers } from "@harness/chat-composer/setups";
import { ChatControlService } from "@harness/chat-control";
import {
  useChatControlBatchHook,
  useChatControlErrorHook,
  useChatControlOutputHook,
  useChatControlRetryErrorHook,
  useChatControlRpcHandlers,
  useChatControlRunWatch,
  useChatControlStateSyncHandlers,
  useChatControlStreamChunkHook,
  useChatSessionAgentSetup,
  useChatSessionPresetPrepareSetup,
  useChatSessionPresetSetup,
  useChatSessionWorkspaceInstructionsSource,
} from "@harness/chat-control/setups";
import { ChatQueueService } from "@harness/chat-queue";
import {
  useChatQueueContextSyncHook,
  useChatQueueRpcHandlers,
  useChatQueueRunEndHook,
  useChatQueueStateSyncHandlers,
} from "@harness/chat-queue/setups";
import { SessionDigestService, SessionDigestStore } from "@harness/session-digest";
import { sessionWorkspaceIdField } from "@harness/session-digest/types";
import { ChatTranscriptService } from "@harness/chat-transcript";
import {
  useChatTranscriptBatchHook,
  useChatTranscriptNestedToolHook,
  useChatTranscriptOutputHook,
  useChatTranscriptPendingWatch,
  useChatTranscriptRetryErrorHook,
  useChatTranscriptRpcHandlers,
  useChatTranscriptRunEndHook,
  useChatTranscriptRunWatch,
  useChatTranscriptStreamChunkHook,
  useChatTranscriptStreamHandlers,
  useChatTranscriptToolOutputHook,
} from "@harness/chat-transcript/setups";
import { useCodexCodingAgentPreset } from "@harness/codex-coding-agent/setups";
import { ConfiguredAcpAgents } from "@harness/configured-acp-agents";
import {
  useAcpAgentRpcHandlers,
  useAcpAgentStateSyncHandlers,
} from "@harness/configured-acp-agents/setups";
import {
  usePiAiCatalogRpcHandlers,
  usePiAiModelProviderDefinition,
} from "@harness/pi-ai/setups";
import { Context } from "@harness/context";
import { ContextInjectionService } from "@harness/context-injection";
import {
  useContextInjectionSeedHook,
  useContextInjectionUpdateHook,
} from "@harness/context-injection/setups";
import { ContextSizeService } from "@harness/context-size";
import { CwdService } from "@harness/cwd";
import {
  useDeepSeekModelProviderDefinition,
  useDeepSeekProvider,
} from "@harness/deepseek/setups";
import {
  createDescriptor,
  CurrentScope,
  defineSetup,
  inject,
  optionalInject,
  trackSetupDependency,
  useServices,
  useSetup,
  Scope,
} from "@harness/di";
import { useDshCodingAgentPreset } from "@harness/dsh-coding-agent/setups";
import { ImageProcessorService } from "@harness/image-processor";
import { ImageStorageService } from "@harness/image-storage";
import { useImageHandlers } from "@harness/image-storage/setups";
import { useKimiCodingAgentPreset } from "@harness/kimi-coding-agent/setups";
import { KimiExternalHooksService } from "@harness/kimi-external-hooks";
import { KimiPluginRegistry } from "@harness/kimi-plugins";
import {
  useKimiPluginContributions,
  useKimiPluginsRpc,
  useKimiPluginSource,
  useKimiPluginsStateSync,
} from "@harness/kimi-plugins/setups";
import { LinkedTree } from "@harness/linked-tree";
import {
  useAgentLoopRetryOutputHook,
} from "@harness/llm-retry/setups";
import { McpService } from "@harness/mcp";
import {
  useMcpConfigFiles,
  useMcpRpcHandlers,
  useMcpStateSyncHandlers,
} from "@harness/mcp/setups";
import { ScriptedMockLlmProvider } from "@harness/mock-llm";
import { ModelFavorites } from "@harness/model-favorites";
import {
  useModelFavoritesRpcHandlers,
  useModelFavoritesStateSyncHandlers,
} from "@harness/model-favorites/setups";
import { ModelProvider, ModelProviderManager } from "@harness/model-provider";
import { ProviderManagerService } from "@harness/provider-manager";
import {
  useProviderManagerRpcHandlers,
  useProviderManagerStateSyncHandlers,
} from "@harness/provider-manager/setups";
import { ModelSelectionService } from "@harness/model-selection";
import {
  useModelSelectionRootStateSyncHandlers,
  useModelSelectionSessionRpcHandlers,
  useModelSelectionSessionStateSyncHandlers,
  useModelSelectionSessionSync,
} from "@harness/model-selection/setups";
import { usePiCodingAgentPreset } from "@harness/pi-coding-agent/setups";
import { PiCompactionService } from "@harness/pi-compaction";
import { ExtensionService } from "@harness/extensions";
import {
  useExtensionsRpcHandlers,
  useExtensionsStateSyncHandlers,
} from "@harness/extensions/setups";
import { extensionsScope } from "@harness/extensions/types";
import { webExtensionEntry } from "@harness/extensions/web-entry";
import { NpmExtensionSourceService } from "@harness/extensions-npm";
import {
  useNpmExtensionsRpcHandlers,
  useNpmExtensionSourceProvider,
  useNpmExtensionsStateSyncHandlers,
} from "@harness/extensions-npm/setups";
import { RemotePackageService } from "@harness/remote-package";
import { useRemotePackageHandlers } from "@harness/remote-package/setups";
import { RpcServerService } from "@harness/rpc";
import { ScratchWorkspaceService } from "@harness/scratch-workspace";
import { useScratchWorkspaceRpcHandlers } from "@harness/scratch-workspace/setups";
import { SecretStorageService } from "@harness/secret-storage";
import { SessionArchiveService } from "@harness/session-archive";
import {
  useSessionArchiveManagerArchiveHook,
  useSessionArchiveManagerRemoveHook,
  useSessionArchiveManagerUnarchiveHook,
  useSessionArchiveRpcHandlers,
  useSessionArchiveStateSyncHandlers,
} from "@harness/session-archive/setups";
import {
  useSessionDigestRemoveHook,
  useSessionDigestRpcHandlers,
  useSessionDigestStateSyncHandlers,
} from "@harness/session-digest/setups";
import { SessionForkService } from "@harness/session-fork";
import { useSessionForkRpcHandlers } from "@harness/session-fork/setups";
import { SessionStorageHost, SessionStorageService } from "@harness/session-storage";
import { useSessionStorageRemoveHook } from "@harness/session-storage/setups";
import { SessionManager } from "@harness/session-manager";
import {
  useSessionsRpcHandlers,
  useSessionsStateSyncHandlers,
  useSessionTransportSetupHook,
} from "@harness/session-manager/setups";
import { SessionPinService } from "@harness/session-pin";
import {
  useSessionPinArchiveHook,
  useSessionPinRemoveHook,
  useSessionPinRpcHandlers,
  useSessionPinStateSyncHandlers,
} from "@harness/session-pin/setups";
import { SessionSearchService } from "@harness/session-search";
import {
  useSessionSearchIndexHook,
  useSessionSearchRemoveHook,
  useSessionSearchRpcHandlers,
  useSessionSearchStreamHandlers,
  useSessionSearchSyncOnStart,
} from "@harness/session-search/setups";
import {
  recoverSessionStatuses,
  SessionStatusHostService,
  SessionStatusService,
} from "@harness/session-status";
import {
  useSessionStatusHook,
  useSessionStatusRpcHandlers,
  useSessionStatusStateSyncHandlers,
} from "@harness/session-status/setups";
import { SessionTitleService } from "@harness/session-title";
import { useSessionTitleRpcHandlers } from "@harness/session-title/setups";
import { SidechatService } from "@harness/sidechat";
import {
  useSidechatInstructionHook,
  useSidechatRpcHandlers,
  useSidechatSlashCommand,
} from "@harness/sidechat/setups";
import { SkillsService } from "@harness/skills";
import { useSkillsRpcHandlers, useSkillsStateSyncHandlers } from "@harness/skills/setups";
import { SlashCommandRegistry } from "@harness/slash-commands";
import {
  useSlashCommandsRpcHandlers,
  useSlashCommandsStateSyncHandlers,
} from "@harness/slash-commands/setups";
import { SqliteService } from "@harness/sqlite";
import { StateSyncServerService } from "@harness/state-sync";
import { StreamServerService } from "@harness/stream";
import { useSubagentSetupHook } from "@harness/subagent/setups";
import { TerminalService } from "@harness/terminal";
import { useTerminalRpcHandlers, useTerminalStreamHandlers } from "@harness/terminal/setups";
import { ToolCallService } from "@harness/tool-call";
import { RootServerTransport, ServerTransport } from "@harness/transport";
import { InteractionHostService, SessionInteractionService } from "@harness/user-interaction";
import {
  useInteractionRpcHandlers,
  useInteractionStateSyncHandlers,
} from "@harness/user-interaction/setups";
import { ExtensionHostService } from "@harness/vscode-ext-host";
import {
  useExtHostLanguageModels,
  useExtHostRpcHandlers,
  useExtHostStateSyncHandlers,
  useExtHostStreamHandlers,
} from "@harness/vscode-ext-host/setups";
import { WebSearchService } from "@harness/web-search";
import { WorkspaceCatalog } from "@harness/workspace-catalog";
import { WorkspaceFsService } from "@harness/workspace-fs";
import {
  useFilePickerHandlers,
  useWorkspaceRpcHandlers,
  useWorkspaceStateSyncHandlers,
  useWorkspaceStreamHandlers,
} from "@harness/workspace-fs/setups";
import { onScopeDispose } from "reactivity";
import { resolveWebDatabaseOptions, resolveWebDataDir, resolveWebHarnessHome } from "./database.ts";
import { createExtensionLoader } from "./extension-loader.ts";

export interface ServerOptions {
  readonly accessToken?: AccessTokenService;
  readonly database?: SqliteService;
  readonly extensionHostWorkerPath?: string;
  readonly deepSeekApiKey?: string;
  readonly mockLlm?: boolean;
}

export function createServerScope(options: ServerOptions = {}) {
  const scope = Scope.createRoot({ id: "web-server" });
  try {
    // Production watchers can report an initial route error without propagating it.
    let registering = true;
    let failure: { error: unknown } | undefined;
    scope.setup(() => {
      try {
        useServer(options);
      } catch (error) {
        if (registering && String(error) !== "Symbol(setup-not-ready)") failure = { error };
        throw error;
      }
    });
    registering = false;
    if (failure) throw failure.error;
    scope.run(() => recoverSessionStatuses());
  } catch (error) {
    try {
      scope.dispose();
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], "Web runtime startup and cleanup failed");
    }
    throw error;
  }
  return scope;
}

export function useServer(options: ServerOptions = {}): void {
  const dataDir = resolveWebDataDir();
  const secretKeyFile = process.env["HARNESS_SECRET_STORAGE_KEY_FILE"];

  const configuredSecretKey = secretKeyFile ? readFileSync(secretKeyFile) : undefined;
  useServices([
    createDescriptor(
      AccessTokenService,
      options.accessToken ? { source: options.accessToken } : { token: process.env.HARNESS_TOKEN },
    ),
    [ServerTransport, RootServerTransport],
    RpcServerService,
    StreamServerService,
    StateSyncServerService,
    createDescriptor(
      SqliteService,
      options.database ? { source: options.database } : resolveWebDatabaseOptions(),
    ),
    createDescriptor(SecretStorageService, {
      profileId: "default",
      key: configuredSecretKey,
    }),
    ImageProcessorService,
    createDescriptor(
      ImageStorageService,
      resolve(dataDir, "attachments"),
    ),
    WorkspaceFsService,
    WorkspaceCatalog,
    ScratchWorkspaceService,
    LinkedTree,
    ModelProviderManager,
    ProviderManagerService,
    ConfiguredAcpAgents,
    ModelFavorites,
    WebSearchService,
    AgentPresetRegistry,
    SessionManager,
    SessionArchiveService,
    SessionPinService,
    SessionSearchService,
    SessionStorageHost,
    SessionDigestStore,
    SessionStatusHostService,
    InteractionHostService,
    McpService,
    KimiPluginRegistry,
    createDescriptor(ExtensionHostService, {
      workerPath: options.extensionHostWorkerPath,
      storageRoot: resolve(dataDir, "vscode"),
    }),
    RemotePackageService,
    TerminalService,
  ]);

  inject(SessionManager).hooks.setup.use(({ id }, next) => {
    const digestStore = optionalInject(SessionDigestStore);
    const workspaces = inject(WorkspaceCatalog);
    const cwd = workspaces
      .resolve(digestStore?.digests.get(id)?.get(sessionWorkspaceIdField))
      ?.folders[0]?.trim();
    useServices([
      KimiExternalHooksService,
      createDescriptor(CwdService, cwd || undefined),
      createDescriptor(SessionStorageService, { id }),
      createDescriptor(SessionDigestService, { id }),
      ModelSelectionService,
      SkillsService,
      SlashCommandRegistry,
      ToolCallService,
      ChatControlService,
      ChatQueueService,
      ChatTranscriptService,
      SessionStatusService,
      SessionInteractionService,
      SessionTitleService,
      SessionForkService,
      SidechatService,
    ]);
    next();
  });
  useChatSessionPresetPrepareSetup();
  inject(SessionManager).hooks.setup.use(({ id }, next) => {
    useSetup(() => {
      const sessionInfo = trackSetupDependency(() => inject(SessionManager).sessions.get(id));
      if (!sessionInfo || sessionInfo.draft) return;
      useServices([
        Context,
        ContextSizeService,
        PiCompactionService,
        AgentsMdService,
        AgentLoop,
        ContextInjectionService,
      ]);
      useAgentLoop();
      useAgentLoopRetryOutputHook();
      useChatControlRetryErrorHook();
      useChatControlBatchHook();
      useChatControlStreamChunkHook();
      useChatControlOutputHook();
      useChatControlErrorHook();
      useChatControlRunWatch();
      useChatTranscriptPendingWatch();
      useChatTranscriptRunWatch();
      useChatTranscriptRunEndHook();
      useChatTranscriptRetryErrorHook();
      useChatTranscriptToolOutputHook();
      useChatTranscriptNestedToolHook();
      useChatTranscriptBatchHook();
      useChatTranscriptStreamChunkHook();
      useChatTranscriptOutputHook();
      useSessionStatusHook();
      useContextInjectionSeedHook();
      useContextInjectionUpdateHook();
    });
    next();
  });
  useChatSessionWorkspaceInstructionsSource();
  useChatSessionAgentSetup();
  useChatSessionPresetSetup();
  useSubagentSetupHook();
  useKimiPluginContributions();
  useExtensions(resolve(resolveWebHarnessHome(), "extensions"));
  useProviders(options);
  useHandlers();
}

const useExtensions = defineSetup((directory: string) => {
  const remotePackages = inject(RemotePackageService);
  const loader = createExtensionLoader();
  const scope = inject(CurrentScope).createChild({ id: extensionsScope });
  onScopeDispose(() => {
    scope.dispose();
    loader.close();
  });
  scope.provideAll([
    [ServerTransport, inject(ServerTransport).childScope(extensionsScope)],
    RpcServerService,
    StreamServerService,
    StateSyncServerService,
    createDescriptor(ExtensionService, {
      load: loader.load,
      entries: {
        [webExtensionEntry]: {
          conditions: ["browser", "import"],
          mount: (id, path, revision, root) => {
            const unregister = remotePackages.register({ id, entry: path as string, revision, root });
            onScopeDispose(unregister);
          },
        },
      },
    }),
    NpmExtensionSourceService,
  ]);
    scope.setup(() => {
      useExtensionsStateSyncHandlers();
      useExtensionsRpcHandlers();
      useNpmExtensionSourceProvider({ directory });
      useNpmExtensionsRpcHandlers();
      useNpmExtensionsStateSyncHandlers();
      useKimiPluginSource({ directory: resolve(directory, "kimi") });
      useKimiPluginsRpc();
      useKimiPluginsStateSync();
    });
  },
);

const useProviders = defineSetup(({ deepSeekApiKey, mockLlm }: ServerOptions) => {
  // Browser e2e tests run against a model that answers once and then holds the run until it is stopped.
  if (mockLlm) {
    const provider = inject(ModelProviderManager).createProviderScope("mock");
    onScopeDispose(() => provider.dispose());
    provider.provide(
      ModelProvider,
      createDescriptor(ScriptedMockLlmProvider, async (ctx) => {
        ctx.text(`Processed: **${ctx.lastUserText || "Request"}**`);
        await ctx.flush();
        await ctx.waitForAbort();
      }),
    );
    return;
  }
  if (deepSeekApiKey) useDeepSeekProvider({ apiKey: deepSeekApiKey });
});

const useHandlers = defineSetup(() => {
  useSessionsStateSyncHandlers();
  useSessionsRpcHandlers();
  useSessionTransportSetupHook();
  useSessionStorageRemoveHook();
  useSessionDigestStateSyncHandlers();
  useSessionDigestRpcHandlers();
  useSessionDigestRemoveHook();
  useSessionTitleRpcHandlers();
  useSessionPinRemoveHook();
  useSessionPinArchiveHook();
  useSessionPinStateSyncHandlers();
  useSessionPinRpcHandlers();
  usePiCodingAgentPreset();
  useCodexCodingAgentPreset({ defaultModeRequestUserInput: true, multiAgent: true });
  useDshCodingAgentPreset();
  useInteractionStateSyncHandlers();
  useInteractionRpcHandlers();
  useKimiCodingAgentPreset();
  useWorkspaceStateSyncHandlers();
  useWorkspaceRpcHandlers();
  useWorkspaceStreamHandlers();
  useScratchWorkspaceRpcHandlers();
  useFilePickerHandlers();
  useSessionArchiveManagerArchiveHook();
  useSessionArchiveManagerUnarchiveHook();
  useSessionArchiveManagerRemoveHook();
  useSessionArchiveStateSyncHandlers();
  useSessionArchiveRpcHandlers();
  useSessionSearchRemoveHook();
  useSessionSearchIndexHook();
  useSessionSearchSyncOnStart();
  useSessionSearchRpcHandlers();
  useSessionSearchStreamHandlers();
  useSessionForkRpcHandlers();
  useSidechatSlashCommand();
  useSidechatInstructionHook();
  useSidechatRpcHandlers();
  useSessionStatusStateSyncHandlers();
  useSessionStatusRpcHandlers();
  useProviderManagerStateSyncHandlers();
  useProviderManagerRpcHandlers();
  useDeepSeekModelProviderDefinition();
  usePiAiModelProviderDefinition();
  usePiAiCatalogRpcHandlers();
  useAcpAgentStateSyncHandlers();
  useAcpAgentRpcHandlers();
  useModelFavoritesRpcHandlers();
  useModelFavoritesStateSyncHandlers();
  useModelSelectionRootStateSyncHandlers();
  useModelSelectionSessionStateSyncHandlers();
  useModelSelectionSessionSync();
  useModelSelectionSessionRpcHandlers();
  useChatTranscriptRpcHandlers();
  useChatTranscriptStreamHandlers();
  useChatControlStateSyncHandlers();
  useChatControlRpcHandlers();
  useChatQueueContextSyncHook();
  useChatQueueRunEndHook();
  useChatQueueStateSyncHandlers();
  useChatQueueRpcHandlers();
  useChatComposerDraftRpcHandlers();
  useSkillsStateSyncHandlers();
  useSkillsRpcHandlers();
  useSlashCommandsStateSyncHandlers();
  useSlashCommandsRpcHandlers();
  useExtHostStateSyncHandlers();
  useExtHostLanguageModels();
  useExtHostRpcHandlers();
  useExtHostStreamHandlers();
  useMcpStateSyncHandlers();
  useMcpRpcHandlers();
  useMcpConfigFiles();
  useImageHandlers();
  useTerminalRpcHandlers();
  useTerminalStreamHandlers();
  useRemotePackageHandlers();
});
