import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { AccessPolicyService, AccessScope } from "@harness/access";
import { useAccessStateSyncHandlers, useTransportAccessMiddleware } from "@harness/access/setups";
import { AgentLoop } from "@harness/agent-loop";
import { useAgentLoop } from "@harness/agent-loop/setups";
import { AgentPresetRegistry } from "@harness/agent-preset";
import {
  useAgentPresetModule,
  useAgentPresetPrepareHook,
  useAgentPresetSetup,
} from "@harness/agent-preset/setups";
import { useImageStorageRequestHook } from "@harness/image-storage/setups";
import {
  useSessionAccessHooks,
  useSessionDigestUndraftHook,
} from "@harness/session-digest/setups";
import { SessionInstructionsService } from "@harness/session-instructions";
import { useSessionInstructionsSource } from "@harness/session-instructions/setups";
import { useSessionTitleFirstInputHook } from "@harness/session-title/setups";
import { AgentsMdService } from "@harness/agents-md";
import { ChatControlService } from "@harness/chat-control";
import {
  useChatControlErrorHook,
  useChatControlOutputHook,
  useChatControlRetryErrorHook,
  useChatControlRunWatch,
  useChatControlStreamChunkHook,
  useChatControlSteerToolHook,
} from "@harness/chat-control/setups";
import { ChatTranscriptService } from "@harness/chat-transcript";
import {
  useChatTranscriptToolCallHook,
  useChatTranscriptOutputHook,
  useChatTranscriptStreamChunkHook,
} from "@harness/chat-transcript/setups";
import { usePiAiModelProviderDefinition } from "@harness/pi-ai/setups";
import { ProviderManagerService } from "@harness/provider-manager";
import { Context } from "@harness/context";
import { ContextInjectionService } from "@harness/context-injection";
import {
  useContextInjectionSeedHook,
  useContextInjectionUpdateHook,
} from "@harness/context-injection/setups";
import { ContextSizeService } from "@harness/context-size";
import { CwdService } from "@harness/cwd";
import { useDeepSeekProvider } from "@harness/deepseek/setups";
import { computed } from "reactivity";
import {
  createDescriptor,
  defineSetup,
  inject,
  optionalInject,
  trackSetupDependency,
  useServices,
  useSetup,
  Scope,
} from "@harness/di";
import { ExecutorManager } from "@harness/executor-manager";
import { BuiltinSkillsService } from "@harness/builtin-skills";
import { useBuiltinSkillsProvider } from "@harness/builtin-skills/setups";
import { FsService, OsFsPath } from "@harness/fs";
import { NodeFsService } from "@harness/fs-node";
import { useLocalOsFsProvider } from "@harness/fs-node/setups";
import { HarnessIdentityService } from "@harness/harness-identity";
import { useHarnessIdentityRpcHandlers } from "@harness/harness-identity/setups";
import { TelemetryService, TelemetryTransport } from "@harness/telemetry";
import { NostrTelemetryTransport } from "@harness/telemetry-nostr";
import { ImageProcessorService } from "@harness/image-processor";
import { ImageStorageService } from "@harness/image-storage";
import { useSessionImageSetupHook } from "@harness/session-images/setups";
import { LinkedTree } from "@harness/linked-tree";
import {
  useAgentLoopRetryOutputHook,
} from "@harness/llm-retry/setups";
import { McpService } from "@harness/mcp";
import { ModelFavorites } from "@harness/model-favorites";
import { ModelPricingService } from "@harness/model-pricing";
import { ModelsDevPricingCatalogService } from "@harness/model-pricing/token-rate";
import { useModelsDevPricingCatalogRefresh } from "@harness/model-pricing/setups";
import { ModelProviderManager } from "@harness/model-provider";
import { ModelSelectionService, RecentModelsService } from "@harness/model-selection";
import {
  useModelSelectionRecentUsageHook,
  useModelSelectionSessionSync,
} from "@harness/model-selection/setups";
import { ModuleLoaderService } from "@harness/module-loader";
import { PiCompactionService } from "@harness/pi-compaction";
import { RpcServerService } from "@harness/rpc";
import { SecretStorageService, type SecretStorageKey } from "@harness/secret-storage";
import { SessionStorageHost, SessionStorageService } from "@harness/session-storage";
import { useSessionStorageRemoveHook } from "@harness/session-storage/setups";
import { SessionDigestService, SessionDigestStore } from "@harness/session-digest";
import { sessionWorkspaceIdField } from "@harness/session-digest/types";
import { SessionExecutorService } from "@harness/session-executor";
import { SessionManager } from "@harness/session-manager";
import { SessionAccessResource } from "@harness/session-manager/access";
import {
  useSessionBranchRemoveHook,
  useSessionTransportSetupHook,
} from "@harness/session-manager/setups";
import {
  recoverSessionStatuses,
  SessionStatusHostService,
  SessionStatusService,
} from "@harness/session-status";
import { useSessionStatusHook } from "@harness/session-status/setups";
import { SessionTitleService } from "@harness/session-title";
import { SkillsService } from "@harness/skills";
import { SlashCommandRegistry } from "@harness/slash-commands";
import { SqliteService } from "@harness/sqlite";
import { StateSyncServerService } from "@harness/state-sync";
import { StreamServerService } from "@harness/stream";
import { useSubagentSetupHook } from "@harness/subagent/setups";
import { TerminalService } from "@harness/terminal";
import { TokenEstimatorService } from "@harness/token-estimator";
import { TokenUsageStore } from "@harness/token-usage";
import {
  useSessionTokenUsageSetupHook,
  useTokenUsage,
} from "@harness/token-usage/setups";
import { ToolCallService } from "@harness/tool-call";
import { RootServerTransport, ServerTransport } from "@harness/transport";
import {
  InteractionHostService,
  SessionInteractionService,
} from "@harness/user-interaction";
import { WebSearchService } from "@harness/web-search";
import { WorkspaceCatalog, type Workspace } from "@harness/workspace-catalog";

function firstLocalFolder(ws: Pick<Workspace, "executors"> | undefined): string | undefined {
  return ws?.executors.find((exec) => exec.executorId === undefined)?.folders[0]?.path;
}

export interface AcpScopeOptions {
  readonly dbPath?: string;
  readonly deepSeekApiKey?: string;
}

export function createAcpScope(options: AcpScopeOptions = {}): Scope {
  const dataDir = process.env.HARNESS_DATA_DIR;
  const dbPath =
    options.dbPath ??
    (dataDir === ":memory:" ? ":memory:" : join(dataDir ?? ".harness/data", "harness.db"));
  if (dbPath !== ":memory:") mkdirSync(dirname(dbPath), { recursive: true });

  const secretKeyFile = process.env.HARNESS_SECRET_STORAGE_KEY_FILE;
  const configuredSecretKey: SecretStorageKey | undefined = secretKeyFile
    ? readFileSync(secretKeyFile)
    : dbPath === ":memory:"
      ? undefined
      : { file: join(dirname(dbPath), "secret-storage.key") };

  const scope = Scope.createRoot({ id: "acp-server" });
  try {
    scope.setup(() => {
      useServices([
        [ServerTransport, RootServerTransport],
        AccessPolicyService,
        RpcServerService,
        StreamServerService,
        StateSyncServerService,
        createDescriptor(SqliteService, { path: dbPath }),
        HarnessIdentityService,
        [TelemetryTransport, NostrTelemetryTransport],
        createDescriptor(TelemetryService, {
          isDev: !process.env["HARNESS_COMMIT"] || process.env["HARNESS_COMMIT"] === "dev",
        }),
        createDescriptor(NodeFsService, { overrideId: `fsi_acp_${crypto.randomUUID()}` }),
        FsService,
        BuiltinSkillsService,
        TokenEstimatorService,
        createDescriptor(SecretStorageService, {
          profileId: "default",
          key: configuredSecretKey,
        }),
        ImageProcessorService,
        createDescriptor(
          ImageStorageService,
          join(dirname(dbPath === ":memory:" ? (dataDir && dataDir !== ":memory:" ? dataDir : ".harness/data") : dbPath), "attachments"),
        ),
        WorkspaceCatalog,
        SessionInstructionsService,
        LinkedTree,
        ModelProviderManager,
        ModelPricingService,
        ModelsDevPricingCatalogService,
        ProviderManagerService,
        ModelFavorites,
        RecentModelsService,
        WebSearchService,
        AgentPresetRegistry,
        ModuleLoaderService,
        ExecutorManager,
        SessionManager,
        SessionStorageHost,
        SessionDigestStore,
        TokenUsageStore,
        SessionStatusHostService,
        InteractionHostService,
        McpService,
        TerminalService,
      ]);

      const digestStore = optionalInject(SessionDigestStore);
      const workspaces = inject(WorkspaceCatalog);
      inject(SessionManager).hooks.setup.use(({ id }, next) => {
        const cwd = firstLocalFolder(
          workspaces.resolve(digestStore?.digests.get(id)?.get(sessionWorkspaceIdField)),
        );
        useServices([
          createDescriptor(AccessScope, SessionAccessResource.create({ sessionId: id })),
          createDescriptor(CwdService, cwd || undefined),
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
        next();
      });
      useSessionTransportSetupHook();
      useLocalOsFsProvider();
      useBuiltinSkillsProvider();
      useAgentPresetPrepareHook(() => useServices([ModelSelectionService]));
      const sessionManager = inject(SessionManager);
      sessionManager.hooks.setup.use(({ id }, next) => {
        const isActive = computed(() => {
          const sessionInfo = sessionManager.sessions.get(id);
          return sessionInfo !== undefined && !sessionInfo.draft;
        });
        useSetup(() => {
          if (!trackSetupDependency(() => isActive.value)) return;
          useServices([
            Context,
            ContextSizeService,
            PiCompactionService,
            AgentsMdService,
            AgentLoop,
            ChatControlService,
            ContextInjectionService,
            ChatTranscriptService,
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
          useChatTranscriptToolCallHook();
          useChatTranscriptStreamChunkHook();
          useChatTranscriptOutputHook();
          useSessionStatusHook();
          useContextInjectionSeedHook();
          useContextInjectionUpdateHook();
          useSessionInstructionsSource();
          useAgentPresetSetup();
        });
        next();
      });
      useModelSelectionSessionSync();
      useSessionDigestUndraftHook();
      useSubagentSetupHook();
      useSessionBranchRemoveHook();
      useSessionStorageRemoveHook();
      useSessionImageSetupHook();
      useTokenUsage();
      useSessionTokenUsageSetupHook();
      useModelsDevPricingCatalogRefresh();
      usePiAiModelProviderDefinition();

      const deepSeekApiKey = options.deepSeekApiKey ?? process.env.DEEPSEEK_API_KEY;
      if (deepSeekApiKey) useDeepSeekProvider({ apiKey: deepSeekApiKey });

      const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
      const useBuiltinPresets = defineSetup(() => {
        const harnessId = inject(HarnessIdentityService).id;
        const presetPath = (rel: string) => OsFsPath.create({ harnessId, path: resolve(repoRoot, rel) });
        useAgentPresetModule(presetPath("packages/pi-coding-agent/src/preset.ts"));
        useAgentPresetModule(presetPath("packages/codex-coding-agent/src/preset.ts"));
        useAgentPresetModule(presetPath("packages/kimi-coding-agent/src/preset.ts"));
      });
      useBuiltinPresets();
      useTransportAccessMiddleware();
      useAccessStateSyncHandlers();
      useSessionAccessHooks();
      useHarnessIdentityRpcHandlers();
    });
    scope.run(() => recoverSessionStatuses());
  } catch (error) {
    try {
      scope.dispose();
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], "ACP runtime startup and cleanup failed");
    }
    throw error;
  }
  return scope;
}
