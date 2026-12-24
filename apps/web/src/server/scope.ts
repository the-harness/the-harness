import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { AccessPolicyService, AccessScope } from "@harness/access";
import { AccessTokenService } from "@harness/access-token";
import { useAccessStateSyncHandlers, useTransportAccessMiddleware } from "@harness/access/setups";
import { AcpAgentPreset } from "@harness/acp-coding-agent";
import { useAcpModeHandlers } from "@harness/acp-coding-agent/setups";
import { AgentLoop } from "@harness/agent-loop";
import { useAgentLoop } from "@harness/agent-loop/setups";
import { AgentPresetRegistry, sessionPresetField } from "@harness/agent-preset";
import { createCodexCodingAgentPreset } from "@harness/codex-coding-agent";
import { createDshCodingAgentPreset } from "@harness/dsh-coding-agent";
import { createKimiCodingAgentPreset } from "@harness/kimi-coding-agent";
import { createPiCodingAgentPreset } from "@harness/pi-coding-agent";
import {
  useAgentPresetModule,
  useAgentPresetPrepareHook,
  useAgentPresetSessionSetupHook,
  useAgentPresetSetup,
  useAgentPresetStateSyncHandlers,
} from "@harness/agent-preset/setups";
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
import { ChatOutlineService } from "@harness/chat-outline";
import { useChatOutlineRpcHandlers } from "@harness/chat-outline/setups";
import { ChatTranscriptService } from "@harness/chat-transcript";
import {
  useChatTranscriptToolCallHook,
  useChatTranscriptOutputHook,
  useChatTranscriptRpcHandlers,
  useChatTranscriptStreamChunkHook,
  useChatTranscriptStreamHandlers,
} from "@harness/chat-transcript/setups";
import { ConfiguredAcpAgents } from "@harness/configured-acp-agents";
import {
  useAcpAgentRpcHandlers,
  useAcpAgentStateSyncHandlers,
} from "@harness/configured-acp-agents/setups";
import { usePiAiCatalogRpcHandlers, usePiAiModelProviderDefinition } from "@harness/pi-ai/setups";
import { Context } from "@harness/context";
import { ContextInjectionService } from "@harness/context-injection";
import {
  useContextInjectionSeedHook,
  useContextInjectionUpdateHook,
} from "@harness/context-injection/setups";
import { ContextSizeService } from "@harness/context-size";
import { ContextUsageService } from "@harness/context-usage";
import { useContextUsage, useContextUsageStateSyncHandlers } from "@harness/context-usage/setups";
import { useDeepSeekModelProviderDefinition, useDeepSeekProvider } from "@harness/deepseek/setups";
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
import { ExecutorManager, useExecutorOsFsProvider } from "@harness/executor-manager";
import { useSshExecutorHost } from "@harness/executor-ssh/setups";
import { FsService, OsFsPath } from "@harness/fs";
import { useFsHandlers } from "@harness/fs/setups";
import { NodeFsService } from "@harness/fs-node";
import { useLocalOsFsProvider } from "@harness/fs-node/setups";
import { BuiltinSkillsService } from "@harness/builtin-skills";
import { useHarnessAssemblySkill } from "@harness/assembly-skill";
import { useBuiltinSkillsProvider, useBuiltinSkillsRoot } from "@harness/builtin-skills/setups";
import type { HarnessRegistry } from "@harness/gateway";
import { HarnessIdentityService } from "@harness/harness-identity";
import { SshHarnessesService } from "@harness/harness-ssh";
import {
  useSshHarnesses,
  useSshHarnessRpcHandlers,
  useSshHarnessStreamHandlers,
} from "@harness/harness-ssh/setups";
import { useHarnessIdentityRpcHandlers } from "@harness/harness-identity/setups";
import { ImageProcessorService } from "@harness/image-processor";
import { ImageStorageService } from "@harness/image-storage";
import { useImageHandlers, useImageStorageRequestHook } from "@harness/image-storage/setups";
import { useSessionImageHandlers, useSessionImageSetupHook } from "@harness/session-images/setups";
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
import { useAgentLoopRetryOutputHook } from "@harness/llm-retry/setups";
import { McpService } from "@harness/mcp";
import { useMcpConfigFiles, useMcpRpcHandlers, useMcpStateSyncHandlers } from "@harness/mcp/setups";
import { ScriptedMockLlmProvider } from "@harness/mock-llm";
import { ConfigStoreService } from "@harness/config";
import { useConfigRpcHandlers, useConfigStreamHandlers } from "@harness/config/setups";
import { TelemetryService, TelemetryTransport } from "@harness/telemetry";
import { NostrTelemetryTransport } from "@harness/telemetry-nostr";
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
import { ModelSelectionService, RecentModelsService } from "@harness/model-selection";
import {
  useModelSelectionRecentUsageHook,
  useModelSelectionRootStateSyncHandlers,
  useModelSelectionSessionRpcHandlers,
  useModelSelectionSessionStateSyncHandlers,
  useModelSelectionSessionSync,
} from "@harness/model-selection/setups";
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
import { createHostLlmBridgeTransport } from "@harness/remote-llm-bridge";
import { RemotePackageService } from "@harness/remote-package";
import { useRemotePackageHandlers } from "@harness/remote-package/setups";
import { RpcServerService } from "@harness/rpc";
import { ScratchWorkspaceService } from "@harness/scratch-workspace";
import { useScratchWorkspaceRpcHandlers } from "@harness/scratch-workspace/setups";
import { SecretStorageService, type SecretStorageKey } from "@harness/secret-storage";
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
  useSessionAccessHooks,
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
import { useSessionWorkspaceTargets } from "@harness/session-executor/setups";
import { SessionManager } from "@harness/session-manager";
import { SessionAccessResource } from "@harness/session-manager/access";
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
import {
  useSessionTitleFirstInputHook,
  useSessionTitleRpcHandlers,
} from "@harness/session-title/setups";
import { SidechatService } from "@harness/sidechat";
import {
  useSidechatInstructionHook,
  useSidechatRpcHandlers,
  useSidechatSlashCommand,
} from "@harness/sidechat/setups";
import { SkillsService } from "@harness/skills";
import { useSkillsRpcHandlers, useSkillsStateSyncHandlers } from "@harness/skills/setups";
import type { ShareService } from "@harness/share";
import { useShareRevocationHooks } from "@harness/share/setups";
import { SlashCommandRegistry } from "@harness/slash-commands";
import {
  useSlashCommandsRpcHandlers,
  useSlashCommandsStateSyncHandlers,
} from "@harness/slash-commands/setups";
import { SqliteService } from "@harness/sqlite";
import { useSqliteAutoFlush } from "@harness/sqlite/setups";
import { StateSyncServerService } from "@harness/state-sync";
import { computed } from "reactivity";
import { StreamServerService } from "@harness/stream";
import { useSubagentSetupHook } from "@harness/subagent/setups";
import { TerminalService } from "@harness/terminal";
import { useTerminalRpcHandlers, useTerminalStreamHandlers } from "@harness/terminal/setups";
import { BrowserCookieService } from "@harness/browser-cookie";
import { BrowserAuthService } from "@harness/browser-auth";
import { useBrowserAuthRpcHandlers } from "@harness/browser-auth/setups";
import {
  BrowserProxyConfigToken,
  BrowserProxyService,
  BrowserSessionManager,
  BrowserUiBridgeService,
} from "@harness/browser-proxy";
import {
  useBrowserProxyRpcHandlers,
  useBrowserUiBridgeHandlers,
} from "@harness/browser-proxy/setups";
import { openUrlInSystemBrowser, useBrowserSessionOpener } from "@harness/browser/setups";
import { BrowserAxService } from "@harness/browser-ax";
import { BrowserCdpConfigToken, BrowserCdpService } from "@harness/browser-cdp";
import { useBrowserCdpHandlers } from "@harness/browser-cdp/setups";
import { useBrowserTools } from "@harness/browser-tools/setups";
import { TokenEstimatorService } from "@harness/token-estimator";
import { ToolCallService } from "@harness/tool-call";
import { useToolCallContextUsageHook } from "@harness/tool-call/setups";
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
import { WorkspaceBrowseService } from "@harness/workspace-fs";
import {
  useWorkspaceAccessHooks,
  useWorkspaceStateSyncHandlers,
} from "@harness/workspace-fs/setups";
import { onScopeDispose } from "reactivity";
import { resolveWebDatabaseOptions, resolveWebDataDir, resolveWebHarnessHome } from "./database.ts";
import { resolveSshBoot } from "./ssh-boot.ts";
import { ModuleLoaderService } from "@harness/module-loader";

export interface ServerOptions {
  readonly database?: SqliteService;
  readonly extensionHostWorkerPath?: string;
  readonly deepSeekApiKey?: string;
  readonly mockLlm?: boolean;
  readonly browserHostOrigin?: string;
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

export async function setupServerGateway(
  scope: Scope,
  registry: HarnessRegistry,
  shares: ShareService,
): Promise<void> {
  scope.provide(SshHarnessesService);
  scope.get(RemotePackageService).useHarnessResolver((harnessId) => registry.resolve(harnessId));
  scope.setup(() => {
    useSshHarnesses(registry, {
      resolveBoot: resolveSshBoot,
      createReverseTransport: createHostLlmBridgeTransport,
    });
    useSshHarnessStreamHandlers();
    useSshHarnessRpcHandlers();
    useShareRevocationHooks(shares);
  });
  await scope.ready();
}

declare const __HARNESS_COMMIT__: string | undefined;

export function resolveTelemetryCommit(): string {
  if (typeof __HARNESS_COMMIT__ === "string" && __HARNESS_COMMIT__) {
    return __HARNESS_COMMIT__;
  }
  return process.env["HARNESS_COMMIT"] ?? "dev";
}

export function useServer(options: ServerOptions = {}): void {
  const dataDir = resolveWebDataDir();
  const secretKeyFile = process.env["HARNESS_SECRET_STORAGE_KEY_FILE"];

  const configuredSecretKey: SecretStorageKey | undefined = secretKeyFile
    ? readFileSync(secretKeyFile)
    : process.env.HARNESS_DATA_DIR === ":memory:"
      ? undefined
      : { file: resolve(dataDir, "secret-storage.key") };
  useServices([
    [ServerTransport, RootServerTransport],
    AccessPolicyService,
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
    createDescriptor(ImageStorageService, resolve(dataDir, "attachments")),
    WorkspaceBrowseService,
    WorkspaceCatalog,
    ScratchWorkspaceService,
    LinkedTree,
    ModelProviderManager,
    ModelPricingService,
    ModelsDevPricingCatalogService,
    ProviderManagerService,
    ConfiguredAcpAgents,
    ConfigStoreService,
    [TelemetryTransport, NostrTelemetryTransport],
    createDescriptor(TelemetryService, {
      isDev: resolveTelemetryCommit() === "dev",
    }),
    ModelFavorites,
    RecentModelsService,
    SessionInstructionsService,
    WebSearchService,
    AgentPresetRegistry,
    ModuleLoaderService,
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
    BrowserCookieService,
    BrowserAuthService,
    createDescriptor(BrowserProxyConfigToken, {
      hostOrigin:
        options.browserHostOrigin ??
        process.env.HARNESS_BROWSER_HOST_ORIGIN ??
        `http://localhost:${process.env.PORT ?? 2233}`,
      https: process.env.HARNESS_BROWSER_PROXY_HTTPS === "1",
      certsDir:
        process.env.HARNESS_BROWSER_PROXY_CERTS_DIR || resolve(dataDir, "browser-proxy-certs"),
    }),
    BrowserProxyService,
    BrowserSessionManager,
    BrowserUiBridgeService,
    createDescriptor(BrowserCdpConfigToken, {
      userDataDir: resolve(dataDir, "browser-cdp-profile"),
    }),
    BrowserCdpService,
    BuiltinSkillsService,
  ]);

  inject(BrowserSessionManager).hooks.setup.use((_, next) => {
    useServices([BrowserAxService]);
    next();
  });

  const digestStore = optionalInject(SessionDigestStore);
  const workspaces = inject(WorkspaceCatalog);
  inject(SessionManager).hooks.setup.use(({ id }, next) => {
    useSessionWorkspaceTargets(id);
    useServices([
      createDescriptor(AccessScope, SessionAccessResource.create({ sessionId: id })),
      KimiExternalHooksService,
      createDescriptor(SessionStorageService, { id }),
      createDescriptor(SessionDigestService, { id }),
      SessionExecutorService,
      SkillsService,
      SlashCommandRegistry,
      ToolCallService,
      SessionStatusService,
      createDescriptor(SessionInteractionService, { id }),
      SessionTitleService,
    ]);
    useBuiltinSkillsRoot();
    next();
  });
  useAgentPresetPrepareHook(() => useServices([ModelSelectionService]));
  const sessionManager = inject(SessionManager);
  sessionManager.hooks.setup.use(({ id }, next) => {
    const isActive = computed(() => {
      const sessionInfo = sessionManager.sessions.get(id);
      return sessionInfo !== undefined && !sessionInfo.draft;
    });
    const isAgentReady = computed(() => {
      if (!isActive.value) return false;
      const workspaceId = digestStore?.digests.get(id)?.get(sessionWorkspaceIdField);
      return workspaceId === undefined || workspaces.resolveBinding(workspaceId) !== undefined;
    });
    useSetup(() => {
      if (!trackSetupDependency(() => isActive.value)) return;
      useServices([Context]);
    });
    useSetup(() => {
      if (!trackSetupDependency(() => isAgentReady.value)) return;
      useServices([
        ContextSizeService,
        ContextUsageService,
        PiCompactionService,
        AgentsMdService,
        AgentLoop,
        ChatControlService,
        ContextInjectionService,
        ChatTranscriptService,
        ChatOutlineService,
        ChatQueueService,
        SessionForkService,
        SidechatService,
      ]);
      useAgentLoop();
      useModelSelectionRecentUsageHook();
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
      useChatOutlineRpcHandlers();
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
      useBrowserTools();
      useAgentPresetSetup();
      const preset = trackSetupDependency(() =>
        inject(SessionDigestService).get(sessionPresetField),
      );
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
  useSqliteAutoFlush();
  useProviders(options);
  useHandlers();
}

const useExtensions = defineSetup((directory: string) => {
  const remotePackages = inject(RemotePackageService);
  const scope = inject(CurrentScope).createChild({ id: extensionsScope });
  onScopeDispose(() => {
    scope.dispose();
  });
  scope.provideAll([
    [ServerTransport, inject(ServerTransport).childScope(extensionsScope)],
    RpcServerService,
    StreamServerService,
    StateSyncServerService,
    createDescriptor(ExtensionService, {
      entries: {
        [webExtensionEntry]: {
          conditions: ["browser", "import"],
          mount: (id, path, revision, root) => {
            if (!(path instanceof OsFsPath) || !(root instanceof OsFsPath)) {
              throw new Error(`Web extension entry must be a local OsFsPath: ${String(path)}`);
            }
            const unregister = remotePackages.register({
              id,
              entry: path.path,
              revision,
              root: root.path,
            });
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
});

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

const useBuiltinPresets = defineSetup(() => {
  if (process.env["HARNESS_INSTALLED"] === "1") {
    const registry = inject(AgentPresetRegistry);
    registry.usePreset(createPiCodingAgentPreset());
    registry.usePreset(
      createCodexCodingAgentPreset({ defaultModeRequestUserInput: true, multiAgent: true }),
    );
    registry.usePreset(createDshCodingAgentPreset());
    registry.usePreset(createKimiCodingAgentPreset());
    return;
  }
  const harnessId = inject(HarnessIdentityService).id;
  const repoRoot = fileURLToPath(new URL("../../../../", import.meta.url));
  const presetPath = (rel: string) => OsFsPath.create({ harnessId, path: resolve(repoRoot, rel) });
  useAgentPresetModule(presetPath("packages/pi-coding-agent/src/preset.ts"));
  useAgentPresetModule(presetPath("packages/codex-coding-agent/src/preset.ts"));
  useAgentPresetModule(presetPath("packages/dsh-coding-agent/src/preset.ts"));
  useAgentPresetModule(presetPath("packages/kimi-coding-agent/src/preset.ts"));
  useAgentPresetModule(presetPath("packages/test-coding-agent/src/preset.ts"));
});

const useHandlers = defineSetup(() => {
  useTransportAccessMiddleware();
  useAccessStateSyncHandlers();
  useSessionAccessHooks();
  useHarnessIdentityRpcHandlers();
  useLocalOsFsProvider();
  useExecutorOsFsProvider();
  useBuiltinSkillsProvider();
  useHarnessAssemblySkill({
    harnessRepoRoot: fileURLToPath(new URL("../../../../", import.meta.url)).replace(/\/$/, ""),
  });
  useWorkspaceAccessHooks();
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
  useBuiltinPresets();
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
  useAcpModeHandlers();
  useAcpAgentStateSyncHandlers();
  useAcpAgentRpcHandlers();
  useConfigRpcHandlers();
  useConfigStreamHandlers();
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
  useSessionImageSetupHook();
  useSessionImageHandlers();
  useTerminalRpcHandlers();
  useTerminalStreamHandlers();
  useBrowserProxyRpcHandlers();
  useBrowserUiBridgeHandlers();
  useBrowserCdpHandlers();
  useBrowserSessionOpener(() => {
    const bridge = inject(BrowserUiBridgeService);
    const cdp = inject(BrowserCdpService);
    const accessToken = optionalInject(AccessTokenService);
    return {
      "in-app": (id) => bridge.ensureActiveSession(undefined, id),
      standalone: (id) =>
        bridge.ensureActiveSession(undefined, id, {
          token: accessToken?.token,
          standaloneOpener: openUrlInSystemBrowser,
        }),
      cdp: (id) => cdp.ensureSession(id),
    };
  });
  useBrowserAuthRpcHandlers();
  useRemotePackageHandlers();
  useExecutors();
});

const useExecutors = defineSetup(() => {
  const remotePackages = inject(RemotePackageService);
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
  useSshExecutorHost();
});
