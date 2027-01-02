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
import { CodexCodingAgentPreset } from "@harness/codex-coding-agent";
import { DshCodingAgentPreset } from "@harness/dsh-coding-agent";
import { KimiCodingAgentPreset } from "@harness/kimi-coding-agent";
import { PiCodingAgentPreset } from "@harness/pi-coding-agent";
import {
  useAgentPresetModule,
  useAgentPresetPrepareHook,
  useAgentPresetSessionSetupHook,
  useAgentPresetSetupHook,
  useAgentPresetStateSyncHandlers,
} from "@harness/agent-preset/setups";
import { AgentsMdService } from "@harness/agents-md";
import { AsrService } from "@harness/asr";
import { useAsrRpcHandlers } from "@harness/asr/setups";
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
  useChatTranscriptNoticeFilter,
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
import { DecisionQueueService } from "@harness/decision-queue";
import { useDecisionQueueRootHandlers } from "@harness/decision-queue/setups";
import { useDeepSeekModelProviderDefinition, useDeepSeekProvider } from "@harness/deepseek/setups";
import { useWechatAsrProvider } from "@harness/wechat-asr/setups";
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
import { useBuiltinSkillsProvider } from "@harness/builtin-skills/setups";
import type { HarnessRegistry } from "@harness/gateway";
import { HarnessIdentityService, type HarnessId } from "@harness/harness-identity";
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
  useModelSelectionSubmitGuard,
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
import { AutomationService } from "@harness/automation";
import {
  useAutomationDirectory,
  useAutomationRpcHandlers,
  useAutomationSkill,
  useAutomationStateSyncHandlers,
} from "@harness/automation/setups";
import { JobService } from "@harness/jobs";
import { ScratchWorkspaceService } from "@harness/scratch-workspace";
import { useScratchWorkspaceRpcHandlers } from "@harness/scratch-workspace/setups";
import { SecretStorageService, type SecretStorageKey } from "@harness/secret-storage";
import { SessionArchiveService } from "@harness/session-archive";
import { SessionCommunication } from "@harness/session-communication";
import {
  useSessionArchiveDigestEvictHook,
  useSessionArchiveListHook,
  useSessionArchiveManagerRemoveHook,
  useSessionArchiveRpcHandlers,
} from "@harness/session-archive/setups";
import { SessionDraftService } from "@harness/session-draft";
import {
  useSessionDraftListHook,
  useSessionDraftRemoveHook,
  useSessionDraftRpcHandlers,
  useSessionDraftStateSyncHandlers,
} from "@harness/session-draft/setups";
import {
  useSessionAccessHooks,
  useSessionDigestRemoveHook,
  useSessionDigestUndraftHook,
  useSessionDigestRpcHandlers,
  useSessionDigestStateSyncHandlers,
  useWorkspaceSessionRemoveHook,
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
import { SessionListService } from "@harness/session-list";
import {
  useSessionListRpcHandlers,
  useSessionListStateSyncHandlers,
  useSessionListSyncHooks,
} from "@harness/session-list/setups";
import { SessionRuntimeManager } from "@harness/session-runtime";
import {
  useSessionRuntimeArchiveHook,
  useSessionRuntimeCreateHook,
  useSessionRuntimeRemoveHook,
  useSessionRuntimeRpcHandlers,
  useSessionRuntimeTransportHook,
} from "@harness/session-runtime/setups";
import { SessionAccessResource } from "@harness/session-manager/access";
import {
  useSessionsRpcHandlers,
  useSessionBranchRemoveHook,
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
import { StateSyncServerService } from "@harness/state-sync";
import { computed } from "reactivity";
import { StreamServerService } from "@harness/stream";
import { useSubagentSetupHook } from "@harness/subagent/setups";
import { TerminalService } from "@harness/terminal";
import { useTerminalRpcHandlers, useTerminalStreamHandlers } from "@harness/terminal/setups";
import { useVisualRpcHandlers, useVisualSkill } from "@harness/visual/setups";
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
import { resolveWebDatabasePath, resolveWebDataDir, resolveWebHarnessHome } from "./installed.ts";
import { resolveSshBoot } from "./ssh-boot.ts";
import { ModuleLoaderService } from "@harness/module-loader";

export interface ServerOptions {
  readonly dataDir?: string;
  readonly browserProxyCertsDir?: string;
  readonly extensionHostWorkerPath?: string;
  readonly deepSeekApiKey?: string;
  readonly mockLlm?: boolean;
  readonly browserHostOrigin?: string;
  readonly harnessId?: HarnessId;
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
  return "dev";
}

export function useServer(options: ServerOptions = {}): void {
  const configuredDataDir = options.dataDir ?? process.env.HARNESS_DATA_DIR;
  const isMemoryDataDir = configuredDataDir === ":memory:";
  const dataDir = resolveWebDataDir(configuredDataDir);
  // Built bundles have no workspace source; only Vite dev/test runners execute this file in place.
  const sourceRoot = import.meta.env.DEV
    ? fileURLToPath(new URL("../../../../", import.meta.url))
    : undefined;
  const secretKeyFile = process.env["HARNESS_SECRET_STORAGE_KEY_FILE"];

  const configuredSecretKey: SecretStorageKey | undefined = secretKeyFile
    ? readFileSync(secretKeyFile)
    : isMemoryDataDir
      ? undefined
      : { file: resolve(dataDir, "secret-storage.key") };
  useServices([
    [ServerTransport, RootServerTransport],
    AccessPolicyService,
    RpcServerService,
    StreamServerService,
    StateSyncServerService,
    createDescriptor(SqliteService, { path: resolveWebDatabasePath(configuredDataDir) }),
    options.harnessId
      ? createDescriptor(HarnessIdentityService, options.harnessId)
      : HarnessIdentityService,
    createDescriptor(
      NodeFsService,
      isMemoryDataDir ? { overrideId: `fsi_mem_${crypto.randomUUID()}` } : { stateDir: dataDir },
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
    AsrService,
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
    createDescriptor(ModuleLoaderService, { sourceRoot }),
    ExecutorManager,
    JobService,
    AutomationService,
    SessionManager,
    SessionDraftService,
    SessionListService,
    SessionRuntimeManager,
    SessionCommunication,
    SessionArchiveService,
    SessionPinService,
    SessionSearchService,
    SessionStorageHost,
    SessionDigestStore,
    TokenUsageStore,
    DecisionQueueService,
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
      hostOrigin: options.browserHostOrigin ?? `http://localhost:${process.env.PORT ?? 2233}`,
      https: false,
      certsDir: options.browserProxyCertsDir ?? resolve(dataDir, "browser-proxy-certs"),
    }),
    BrowserProxyService,
    BrowserSessionManager,
    BrowserUiBridgeService,
    createDescriptor(BrowserCdpConfigToken, {
      userDataDir: resolve(dataDir, "browser-cdp-profile"),
    }),
    BrowserCdpService,
  ]);

  inject(BrowserSessionManager).hooks.setup.use((_, next) => {
    useServices([BrowserAxService]);
    next();
  });

  inject(SessionRuntimeManager).hooks.setup.use(({ id }, next) => {
    useSessionWorkspaceTargets(id);
    useServices([
      createDescriptor(AccessScope, SessionAccessResource.create({ sessionId: id })),
      createDescriptor(SessionStorageService, { id }),
      createDescriptor(SessionDigestService, { id }),
      BuiltinSkillsService,
    ]);
    useBuiltinSkillsProvider();
    next();
  });
  useAgentPresetPrepareHook();
  useAgentPresetSetupHook();
  useSubagentSetupHook();
  useKimiPluginContributions();
  useExtensions(resolve(resolveWebHarnessHome(), "extensions"));
  useProviders(options);
  useHandlers(sourceRoot);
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
  if (process.env.HARNESS_WECHAT_ASR_MODEL_DIR) useWechatAsrProvider();
  useModelsDevPricingCatalogRefresh();
});

const useBuiltinPresets = defineSetup((sourceRoot: string | undefined) => {
  if (sourceRoot === undefined) {
    const registry = inject(AgentPresetRegistry);
    registry.usePreset(PiCodingAgentPreset.create());
    registry.usePreset(CodexCodingAgentPreset.create());
    registry.usePreset(DshCodingAgentPreset.create());
    registry.usePreset(KimiCodingAgentPreset.create());
    return;
  }
  const harnessId = inject(HarnessIdentityService).id;
  const presetPath = (rel: string) =>
    OsFsPath.create({ harnessId, path: resolve(sourceRoot, rel) });
  useAgentPresetModule(presetPath("packages/pi-coding-agent/src/preset.ts"));
  useAgentPresetModule(presetPath("packages/codex-coding-agent/src/preset.ts"));
  useAgentPresetModule(presetPath("packages/dsh-coding-agent/src/preset.ts"));
  useAgentPresetModule(presetPath("packages/kimi-coding-agent/src/preset.ts"));
  useAgentPresetModule(presetPath("packages/the-agent-preset/src/preset.ts"));
});

const useHandlers = defineSetup((sourceRoot: string | undefined) => {
  useTransportAccessMiddleware();
  useAccessStateSyncHandlers();
  useSessionAccessHooks();
  useHarnessIdentityRpcHandlers();
  useLocalOsFsProvider();
  useExecutorOsFsProvider();
  useWorkspaceAccessHooks();
  useFsHandlers();
  useSessionsRpcHandlers();
  useAutomationStateSyncHandlers();
  useAutomationRpcHandlers();
  const automationsDir = resolve(resolveWebHarnessHome(), "automations");
  useAutomationDirectory(
    OsFsPath.create({
      harnessId: inject(HarnessIdentityService).id,
      path: automationsDir,
    }),
  );
  const harnessRepoRoot = fileURLToPath(new URL("../../../../", import.meta.url)).replace(
    /\/$/,
    "",
  );
  inject(SessionRuntimeManager).hooks.setup.use((_, next) => {
    useHarnessAssemblySkill({ harnessRepoRoot });
    useVisualSkill();
    useAutomationSkill({ automationsDir });
    next();
  });
  useSessionListSyncHooks();
  useSessionListStateSyncHandlers();
  useSessionListRpcHandlers();
  useSessionDraftRemoveHook();
  useSessionDraftListHook();
  useSessionDraftStateSyncHandlers();
  useSessionDraftRpcHandlers();
  useSessionRuntimeCreateHook();
  useSessionRuntimeArchiveHook();
  useSessionRuntimeRemoveHook();
  useSessionRuntimeTransportHook();
  useVisualRpcHandlers();
  useSessionRuntimeRpcHandlers();
  useSessionBranchRemoveHook();
  useSessionStorageRemoveHook();
  useSessionDigestStateSyncHandlers();
  useSessionDigestRpcHandlers();
  useSessionDigestRemoveHook();
  useSessionDigestUndraftHook();
  useWorkspaceSessionRemoveHook();
  useSessionTitleRpcHandlers();
  useSessionPinRemoveHook();
  useSessionPinArchiveHook();
  useSessionPinStateSyncHandlers();
  useSessionPinRpcHandlers();
  useBuiltinPresets(sourceRoot);
  useAgentPresetStateSyncHandlers();
  useAgentPresetSessionSetupHook();
  useInteractionStateSyncHandlers();
  useInteractionRpcHandlers();
  useWorkspaceStateSyncHandlers();
  useScratchWorkspaceRpcHandlers();
  useSessionArchiveManagerRemoveHook();
  useSessionArchiveDigestEvictHook();
  useSessionArchiveListHook();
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
  useDecisionQueueRootHandlers();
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
  useModelSelectionSessionRpcHandlers();
  useChatComposerDraftRpcHandlers();
  useAsrRpcHandlers();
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
