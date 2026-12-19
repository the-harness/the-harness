import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { AccessTokenService } from "@harness/access-token";
import { AcpAgentPreset } from "@harness/acp-coding-agent";
import { AgentLoop } from "@harness/agent-loop";
import { useAgentLoop } from "@harness/agent-loop/setups";
import { AgentPresetRegistry, sessionPresetIdField } from "@harness/agent-preset";
import {
  useAgentPresetPrepareHook,
  useAgentPresetSessionSetupHook,
  useAgentPresetSetup,
  useAgentPresetStateSyncHandlers,
} from "@harness/agent-preset/setups";
import { brand } from "@harness/brand";
import { AgentsMdService } from "@harness/agents-md";
import { useChatComposerDraftRpcHandlers } from "@harness/chat-composer/setups";
import { ChatControlService } from "@harness/chat-control";
import {
  useChatControlErrorHook,
  useChatControlOutputHook,
  useChatControlRetryErrorHook,
  useChatControlRpcHandlers,
  useChatControlRunWatch,
  useChatControlStateSyncHandlers,
  useChatControlStreamChunkHook,
  useChatControlSteerToolHook,
} from "@harness/chat-control/setups";
import { ChatQueueService } from "@harness/chat-queue";
import {
  useChatQueuePendingSync,
  useChatQueueRpcHandlers,
  useChatQueueIdleHook,
  useChatQueueStateSyncHandlers,
} from "@harness/chat-queue/setups";
import { SessionDigestService, SessionDigestStore } from "@harness/session-digest";
import { sessionWorkspaceIdField } from "@harness/session-digest/types";
import { ChatTranscriptService } from "@harness/chat-transcript";
import {
  useChatTranscriptToolCallHook,
  useChatTranscriptOutputHook,
  useChatTranscriptRpcHandlers,
  useChatTranscriptStreamChunkHook,
  useChatTranscriptStreamHandlers,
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
import { ContextUsageService } from "@harness/context-usage";
import {
  useContextUsage,
  useContextUsageStateSyncHandlers,
} from "@harness/context-usage/setups";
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
  onServiceInit,
  optionalInject,
  trackSetupDependency,
  useServices,
  useSetup,
  Scope,
} from "@harness/di";
import {
  ExecutorHostRpcContract,
  ExecutorHostStateSyncContract,
  ExecutorManager,
  ExecutorTarget,
  ExecutorTargets,
  useExecutorOsFsProvider,
  type ExecutorHostEntry,
  type ExecutorState,
  type RemoteExecutorId,
} from "@harness/executor-manager";
import { createSshExecutor, listSshConfigHosts } from "@harness/executor-ssh";
import { FsService } from "@harness/fs";
import { useFsHandlers } from "@harness/fs/setups";
import { NodeFsService } from "@harness/fs-node";
import { useLocalOsFsProvider } from "@harness/fs-node/setups";
import { HarnessIdentityService } from "@harness/harness-identity";
import { useHarnessIdentityRpcHandlers } from "@harness/harness-identity/setups";
import { ImageProcessorService } from "@harness/image-processor";
import { ImageStorageService } from "@harness/image-storage";
import { useImageHandlers, useImageStorageRequestHook } from "@harness/image-storage/setups";
import { useKimiCodingAgentPreset } from "@harness/kimi-coding-agent/setups";
import { KimiExternalHooksService } from "@harness/kimi-external-hooks";
import { KimiPluginRegistry } from "@harness/kimi-plugins";
import {
  useKimiPluginAgentContributions,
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
import { ModelPricingService } from "@harness/model-pricing";
import { ModelsDevPricingCatalogService } from "@harness/model-pricing/token-rate";
import { useModelsDevPricingCatalogRefresh } from "@harness/model-pricing/setups";
import { ModelProvider, ModelProviderManager } from "@harness/model-provider";
import { TokenUsageStore } from "@harness/token-usage";
import {
  useSessionTokenUsageSetupHook,
  useTokenUsage,
  useTokenUsageRootHandlers,
  useTokenUsageSessionHandlers,
} from "@harness/token-usage/setups";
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
import { VscodeExtensionSourceService } from "@harness/extensions-vscode";
import {
  useVscodeExtensionsRpcHandlers,
  useVscodeExtensionSourceProvider,
  useVscodeExtensionsStateSyncHandlers,
} from "@harness/extensions-vscode/setups";
import { RemotePackageService } from "@harness/remote-package";
import { useRemotePackageHandlers } from "@harness/remote-package/setups";
import { RpcServerService } from "@harness/rpc";
import { ScratchWorkspaceService } from "@harness/scratch-workspace";
import { useScratchWorkspaceRpcHandlers } from "@harness/scratch-workspace/setups";
import { SecretStorageService } from "@harness/secret-storage";
import { SessionArchiveService } from "@harness/session-archive";
import { SessionCommunication, useSessionCommunication } from "@harness/session-communication";
import {
  useSessionArchiveManagerArchiveHook,
  useSessionArchiveManagerRemoveHook,
  useSessionArchiveManagerUnarchiveHook,
  useSessionArchiveRpcHandlers,
  useSessionArchiveStateSyncHandlers,
} from "@harness/session-archive/setups";
import {
  useSessionDigestRemoveHook,
  useSessionDigestUndraftHook,
  useSessionDigestRpcHandlers,
  useSessionDigestStateSyncHandlers,
} from "@harness/session-digest/setups";
import { ChatRewindService } from "@harness/chat-rewind";
import { useChatRewindRpcHandlers } from "@harness/chat-rewind/setups";
import { SessionForkService } from "@harness/session-fork";
import { useSessionForkRpcHandlers } from "@harness/session-fork/setups";
import { SessionStorageHost, SessionStorageService } from "@harness/session-storage";
import { useSessionStorageRemoveHook } from "@harness/session-storage/setups";
import { SessionExecutorService } from "@harness/session-executor";
import { SessionManager } from "@harness/session-manager";
import {
  useSessionsRpcHandlers,
  useSessionsStateSyncHandlers,
  useSessionBranchRemoveHook,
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
  useSessionSearchBatchHook,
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
import { SessionInstructionsService } from "@harness/session-instructions";
import {
  useSessionInstructionsRpcHandlers,
  useSessionInstructionsSource,
  useSessionInstructionsStateSyncHandlers,
} from "@harness/session-instructions/setups";
import { useSessionTitleFirstInputHook, useSessionTitleRpcHandlers } from "@harness/session-title/setups";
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
import { executorsTable } from "./schema.ts";
import { StateSyncServerService, SyncedArrayHost } from "@harness/state-sync";
import { watchEffect } from "reactivity";
import { StreamServerService } from "@harness/stream";
import { useSubagentSetupHook } from "@harness/subagent/setups";
import { TerminalService } from "@harness/terminal";
import { useTerminalRpcHandlers, useTerminalStreamHandlers } from "@harness/terminal/setups";
import { TokenEstimatorService } from "@harness/token-estimator";
import { ToolCallService } from "@harness/tool-call";
import { useToolCallContextUsageHook } from "@harness/tool-call/setups";
import { useDshCodingAgentPreset } from "@harness/dsh-coding-agent/setups";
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
import {
  NodeWorkspaceBrowseRpcContract,
  WORKSPACE_BROWSE_EXECUTOR_MODULE,
  WorkspaceBrowseService,
} from "@harness/workspace-fs";
import {
  stampFilePickerListing,
  stampFilePickerPath,
} from "@harness/workspace-fs/file-picker";
import { NodeFilePickerRpcContract } from "@harness/workspace-fs/file-picker-contract";
import {
  useFilePickerHandlers,
  useWorkspaceBrowseRpcHandlers,
  useWorkspaceStateSyncHandlers,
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
    HarnessIdentityService,
    createDescriptor(
      NodeFsService,
      process.env.HARNESS_DATA_DIR === ":memory:"
        ? { overrideId: `fsi_mem_${crypto.randomUUID()}` }
        : { stateDir: dataDir },
    ),
    FsService,
    TokenEstimatorService,
    createDescriptor(SecretStorageService, {
      profileId: "default",
      key: configuredSecretKey,
    }),
    ImageProcessorService,
    createDescriptor(
      ImageStorageService,
      resolve(dataDir, "attachments"),
    ),
    WorkspaceBrowseService,
    WorkspaceCatalog,
    ScratchWorkspaceService,
    LinkedTree,
    ModelProviderManager,
    ModelPricingService,
    ModelsDevPricingCatalogService,
    ProviderManagerService,
    ConfiguredAcpAgents,
    ModelFavorites,
    SessionInstructionsService,
    WebSearchService,
    AgentPresetRegistry,
    ExecutorManager,
    SessionManager,
    SessionCommunication,
    SessionArchiveService,
    SessionPinService,
    SessionSearchService,
    SessionStorageHost,
    SessionDigestStore,
    TokenUsageStore,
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
    const workspaceId = digestStore?.digests.get(id)?.get(sessionWorkspaceIdField);
    const workspace = workspaces.resolveBinding(workspaceId);
    const localCwd = workspace?.executors.find((e) => e.executorId === undefined)?.folders[0]?.path;
    const targetList =
      !workspace ||
      workspace.executors.length === 0 ||
      (workspace.executors.length === 1 && workspace.executors[0]!.executorId === undefined)
        ? []
        : workspace.executors
            .filter((e) => e.folders.length > 0)
            .map((e) => new ExecutorTarget(e.executorId ?? "local", e.folders[0]!.path, e.prefix));
    useServices([
      KimiExternalHooksService,
      createDescriptor(CwdService, localCwd || undefined),
      ...(targetList.length === 1 && targetList[0]!.executorId !== "local"
        ? [createDescriptor(ExecutorTarget, targetList[0]!.executorId, targetList[0]!.cwd, targetList[0]!.prefix)]
        : []),
      ...(targetList.length > 0 ? [createDescriptor(ExecutorTargets, targetList)] : []),
      createDescriptor(SessionStorageService, { id }),
      createDescriptor(SessionDigestService, { id }),
      SessionExecutorService,
      ModelSelectionService,
      SkillsService,
      SlashCommandRegistry,
      ToolCallService,
      SessionStatusService,
      createDescriptor(SessionInteractionService, { id }),
      SessionTitleService,
    ]);
    next();
  });
  useAgentPresetPrepareHook();
  inject(SessionManager).hooks.setup.use(({ id }, next) => {
    useSetup(() => {
      const sessionInfo = trackSetupDependency(() => inject(SessionManager).sessions.get(id));
      if (!sessionInfo || sessionInfo.draft) return;
      useServices([Context]);
    });
    useSetup(() => {
      const sessionInfo = trackSetupDependency(() => inject(SessionManager).sessions.get(id));
      if (!sessionInfo || sessionInfo.draft) return;
      const workspaceId = trackSetupDependency(() =>
        inject(SessionDigestStore).digests.get(id)?.get(sessionWorkspaceIdField),
      );
      const workspace = trackSetupDependency(() =>
        inject(WorkspaceCatalog).resolveBinding(workspaceId),
      );
      if (workspaceId !== undefined && !workspace) return;
      useServices([
        ContextSizeService,
        ContextUsageService,
        PiCompactionService,
        AgentsMdService,
        AgentLoop,
        ChatControlService,
        ContextInjectionService,
        ChatTranscriptService,
        ChatQueueService,
        SessionForkService,
        SidechatService,
      ]);
      useAgentLoop();
      useAgentLoopRetryOutputHook();
      useChatControlRetryErrorHook();
      useImageStorageRequestHook();
      useSessionTitleFirstInputHook();
      useChatControlStreamChunkHook();
      useChatControlSteerToolHook();
      useChatControlOutputHook();
      useChatControlErrorHook();
      useChatControlRunWatch();
      useSessionCommunication();
      useChatTranscriptToolCallHook();
      useChatTranscriptStreamChunkHook();
      useChatTranscriptOutputHook();
      useSessionStatusHook();
      useContextInjectionSeedHook();
      useContextInjectionUpdateHook();
      useChatTranscriptRpcHandlers();
      useChatTranscriptStreamHandlers();
      useChatQueuePendingSync();
      useChatQueueIdleHook();
      useChatQueueStateSyncHandlers();
      useChatQueueRpcHandlers();
      useSessionForkRpcHandlers();
      useSidechatSlashCommand();
      useSidechatInstructionHook();
      useSidechatRpcHandlers();
      useSessionSearchBatchHook();
      useChatControlStateSyncHandlers();
      useChatControlRpcHandlers();
      useContextUsage();
      useToolCallContextUsageHook();
      useContextUsageStateSyncHandlers();
      useSessionInstructionsSource();
      useKimiPluginAgentContributions();
      useAgentPresetSetup();
      const presetId = trackSetupDependency(() =>
        inject(SessionDigestService).get(sessionPresetIdField),
      );
      const preset =
        presetId !== undefined ? inject(AgentPresetRegistry).presets.get(presetId) : undefined;
      if (!(preset instanceof AcpAgentPreset)) {
        useServices([ChatRewindService]);
        useChatRewindRpcHandlers();
      }
    });
    next();
  });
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
    VscodeExtensionSourceService,
  ]);
    scope.setup(() => {
      useExtensionsStateSyncHandlers();
      useExtensionsRpcHandlers();
      useNpmExtensionSourceProvider({ directory });
      useNpmExtensionsRpcHandlers();
      useNpmExtensionsStateSyncHandlers();
      useVscodeExtensionSourceProvider();
      useVscodeExtensionsRpcHandlers();
      useVscodeExtensionsStateSyncHandlers();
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
  useModelsDevPricingCatalogRefresh();
});

const useHandlers = defineSetup(() => {
  useHarnessIdentityRpcHandlers();
  useLocalOsFsProvider();
  useExecutorOsFsProvider();
  useFsHandlers();
  useSessionsStateSyncHandlers();
  useSessionsRpcHandlers();
  useSessionTransportSetupHook();
  useSessionBranchRemoveHook();
  useSessionStorageRemoveHook();
  useSessionDigestStateSyncHandlers();
  useSessionDigestRpcHandlers();
  useSessionDigestRemoveHook();
  useSessionDigestUndraftHook();
  useSessionTitleRpcHandlers();
  useSessionPinRemoveHook();
  useSessionPinArchiveHook();
  useSessionPinStateSyncHandlers();
  useSessionPinRpcHandlers();
  usePiCodingAgentPreset();
  useCodexCodingAgentPreset({ defaultModeRequestUserInput: true, multiAgent: true });
  useDshCodingAgentPreset();
  useKimiCodingAgentPreset();
  useAgentPresetStateSyncHandlers();
  useAgentPresetSessionSetupHook();
  useInteractionStateSyncHandlers();
  useInteractionRpcHandlers();
  useWorkspaceStateSyncHandlers();
  useScratchWorkspaceRpcHandlers();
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
  useSessionStatusStateSyncHandlers();
  useSessionStatusRpcHandlers();
  useProviderManagerStateSyncHandlers();
  useProviderManagerRpcHandlers();
  useTokenUsage();
  useSessionTokenUsageSetupHook();
  useTokenUsageRootHandlers();
  useTokenUsageSessionHandlers();
  useDeepSeekModelProviderDefinition();
  usePiAiModelProviderDefinition();
  usePiAiCatalogRpcHandlers();
  useAcpAgentStateSyncHandlers();
  useAcpAgentRpcHandlers();
  useModelFavoritesRpcHandlers();
  useSessionInstructionsRpcHandlers();
  useSessionInstructionsStateSyncHandlers();
  useModelFavoritesStateSyncHandlers();
  useModelSelectionRootStateSyncHandlers();
  useModelSelectionSessionStateSyncHandlers();
  useModelSelectionSessionSync();
  useModelSelectionSessionRpcHandlers();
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
  useExecutors();
});

interface ExecutorMeta {
  readonly label: string;
  readonly host: string;
  readonly port?: number;
  readonly user?: string;
  readonly identityFile?: string;
  readonly source: "configured" | "ssh-config";
}

function buildExecutorDetail(meta: ExecutorMeta): string | undefined {
  const target = meta.user && !meta.host.includes("@") ? `${meta.user}@${meta.host}` : meta.host;
  return meta.port ? `${target}:${meta.port}` : target;
}

function toExecutorSlug(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "") || "remote";
}

const useExecutors = defineSetup(() => {
  const sqlite = inject(SqliteService);
  const remotePackages = inject(RemotePackageService);
  const executorManager = inject(ExecutorManager);
  const serverTransport = inject(ServerTransport) as RootServerTransport;
  const repoRoot = fileURLToPath(new URL("../../../../", import.meta.url));
  const unregisterPiPkg = remotePackages.register({
    id: "@harness/pi-tools/executor",
    entry: resolve(repoRoot, "packages/pi-tools/src/executor/index.ts"),
    revision: "v1",
    root: repoRoot,
  });
  const unregisterCodexPkg = remotePackages.register({
    id: "@harness/codex-coding-agent/executor",
    entry: resolve(repoRoot, "packages/codex-coding-agent/src/executor/index.ts"),
    revision: "v1",
    root: repoRoot,
  });
  const unregisterFsExecutorPkg = remotePackages.register({
    id: "@harness/fs-node/executor",
    entry: resolve(repoRoot, "packages/fs-node/src/executor/index.ts"),
    revision: "v1",
    root: repoRoot,
  });
  const unregisterFsPickerPkg = remotePackages.register({
    id: "@harness/workspace-fs/executor",
    entry: resolve(repoRoot, "packages/workspace-fs/src/executor/index.ts"),
    revision: "v1",
    root: repoRoot,
  });
  onScopeDispose(() => {
    unregisterPiPkg();
    unregisterCodexPkg();
    unregisterFsExecutorPkg();
    unregisterFsPickerPkg();
  });

  const metaMap = new Map<RemoteExecutorId, ExecutorMeta>();
  const registerSsh = (executorId: RemoteExecutorId, meta: ExecutorMeta) => {
    metaMap.set(executorId, meta);
    if (executorManager.executors.has(executorId)) return;
    const sshTarget = meta.user && !meta.host.includes("@") ? `${meta.user}@${meta.host}` : meta.host;
    executorManager.register(
      createSshExecutor({
        executorId,
        host: sshTarget,
        port: meta.port,
        identityFile: meta.identityFile,
        sshOptions: ["-o", "ClearAllForwardings=yes"],
        reverseServerTransport: serverTransport,
      }),
    );
  };

  const toEntry = (state: ExecutorState): ExecutorHostEntry => {
    const meta = metaMap.get(state.executorId);
    return {
      id: state.executorId,
      label: meta?.label ?? state.executorId,
      detail: meta ? buildExecutorDetail(meta) : undefined,
      host: meta?.host,
      port: meta?.port,
      user: meta?.user,
      identityFile: meta?.identityFile,
      source: meta?.source ?? "ssh-config",
      status: state.status,
      error: state.error,
    };
  };

  const executorsHost = new SyncedArrayHost<ExecutorHostEntry>([]);
  const syncExecutors = () => {
    const next = Array.from(executorManager.executors.values(), toEntry);
    executorsHost.items.splice(0, executorsHost.items.length, ...next);
  };

  watchEffect(syncExecutors, { flush: "sync" });
  inject(StateSyncServerService).useHandlers(ExecutorHostStateSyncContract, {
    executors: () => executorsHost,
  });

  let executorsReady: Promise<void> | undefined;
  const loadExecutors = async () => {
    await sqlite.ensureTable(executorsTable);
    const rows = await sqlite.read<{
      id: string;
      label: string;
      host: string;
      port: number | null;
      user: string | null;
      identity_file: string | null;
    }>("SELECT id, label, host, port, user, identity_file FROM executors");
    for (const row of rows) {
      registerSsh(brand<RemoteExecutorId>(row.id), {
        label: row.label,
        host: row.host,
        port: row.port ?? undefined,
        user: row.user ?? undefined,
        identityFile: row.identity_file ?? undefined,
        source: "configured",
      });
    }
    const configHosts = await listSshConfigHosts().catch(() => []);
    for (const host of configHosts) {
      const executorId = brand<RemoteExecutorId>(`ssh:${host.alias}`);
      if (metaMap.has(executorId)) continue;
      registerSsh(executorId, {
        label: host.alias,
        host: host.alias,
        port: host.port,
        user: host.user,
        identityFile: host.identityFile,
        source: "ssh-config",
      });
    }
    syncExecutors();
  };
  onServiceInit(() => (executorsReady ??= loadExecutors()));

  const identity = inject(HarnessIdentityService);
  const getRemoteBrowseClient = async (executorId: string) => {
    await executorsReady;
    return await executorManager.getRpcClient(
      brand<RemoteExecutorId>(executorId),
      NodeWorkspaceBrowseRpcContract,
      WORKSPACE_BROWSE_EXECUTOR_MODULE,
    );
  };
  const getRemoteFilePickerClient = async (executorId: string) => {
    await executorsReady;
    return await executorManager.getRpcClient(
      brand<RemoteExecutorId>(executorId),
      NodeFilePickerRpcContract,
      WORKSPACE_BROWSE_EXECUTOR_MODULE,
    );
  };

  useWorkspaceBrowseRpcHandlers({
    getRemoteClient: getRemoteBrowseClient,
  });
  useFilePickerHandlers({
    getRemoteClient: getRemoteFilePickerClient,
  });

  inject(RpcServerService).useHandlers(ExecutorHostRpcContract, {
    list: async () => {
      await executorsReady;
      return Array.from(executorManager.executors.values(), toEntry);
    },
    addSsh: async (input) => {
      await executorsReady;
      const host = input.host.trim();
      const label = input.label?.trim() || host;
      const baseId = `ssh:${toExecutorSlug(label)}`;
      let executorId = brand<RemoteExecutorId>(baseId);
      let suffix = 2;
      while (executorManager.executors.has(executorId)) {
        executorId = brand<RemoteExecutorId>(`${baseId}-${suffix++}`);
      }
      sqlite.write(
        "INSERT INTO executors (id, label, host, port, user, identity_file) VALUES (?, ?, ?, ?, ?, ?)",
        executorId,
        label,
        host,
        input.port ?? null,
        input.user?.trim() || null,
        input.identityFile?.trim() || null,
      );
      registerSsh(executorId, {
        label,
        host,
        port: input.port,
        user: input.user?.trim() || undefined,
        identityFile: input.identityFile?.trim() || undefined,
        source: "configured",
      });
      syncExecutors();
      return toEntry(executorManager.executors.get(executorId)!);
    },
    remove: async ({ executorId }) => {
      await executorsReady;
      const id = brand<RemoteExecutorId>(executorId);
      const meta = metaMap.get(id);
      if (meta?.source !== "configured") return false;
      sqlite.write("DELETE FROM executors WHERE id = ?", id);
      metaMap.delete(id);
      await executorManager.unregister(id);
      syncExecutors();
      return true;
    },
    connect: async ({ executorId }) => {
      await executorsReady;
      const id = brand<RemoteExecutorId>(executorId);
      await executorManager.connect(id);
      syncExecutors();
      return toEntry(executorManager.executors.get(id)!);
    },
    listDirectory: async ({ executorId, path, includeFiles, includeHidden }) => {
      const client = await getRemoteFilePickerClient(executorId);
      const listing = await client.list({ path, includeFiles, includeHidden });
      return stampFilePickerListing(listing, identity.id, brand<RemoteExecutorId>(executorId));
    },
    createDirectory: async ({ executorId, parentPath, name }) => {
      const client = await getRemoteFilePickerClient(executorId);
      const created = await client.createDirectory({ parentPath, name });
      return {
        path: stampFilePickerPath(
          created.path,
          identity.id,
          brand<RemoteExecutorId>(executorId),
        ),
      };
    },
  });
});
