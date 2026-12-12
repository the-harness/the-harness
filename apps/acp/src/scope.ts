import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { AgentLoop } from "@harness/agent-loop";
import { useAgentLoop } from "@harness/agent-loop/setups";
import { AgentPresetRegistry } from "@harness/agent-preset";
import { AgentsMdService } from "@harness/agents-md";
import { ChatControlService } from "@harness/chat-control";
import {
  useChatControlBatchHook,
  useChatControlErrorHook,
  useChatControlOutputHook,
  useChatControlRetryErrorHook,
  useChatControlRunWatch,
  useChatControlStreamChunkHook,
  useChatSessionAgentSetup,
  useChatSessionPresetPrepareSetup,
  useChatSessionPresetSetup,
  useChatSessionWorkspaceInstructionsSource,
} from "@harness/chat-control/setups";
import { ChatTranscriptService } from "@harness/chat-transcript";
import {
  useChatTranscriptBatchHook,
  useChatTranscriptNestedToolHook,
  useChatTranscriptOutputHook,
  useChatTranscriptPendingWatch,
  useChatTranscriptRetryErrorHook,
  useChatTranscriptRunEndHook,
  useChatTranscriptRunWatch,
  useChatTranscriptStreamChunkHook,
  useChatTranscriptToolOutputHook,
} from "@harness/chat-transcript/setups";
import { useCodexCodingAgentPreset } from "@harness/codex-coding-agent/setups";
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
import {
  createDescriptor,
  inject,
  optionalInject,
  trackSetupDependency,
  useServices,
  useSetup,
  Scope,
} from "@harness/di";
import { ImageProcessorService } from "@harness/image-processor";
import { ImageStorageService } from "@harness/image-storage";
import { useKimiCodingAgentPreset } from "@harness/kimi-coding-agent/setups";
import { LinkedTree } from "@harness/linked-tree";
import {
  useAgentLoopRetryOutputHook,
} from "@harness/llm-retry/setups";
import { McpService } from "@harness/mcp";
import { ModelFavorites } from "@harness/model-favorites";
import { ModelProviderManager } from "@harness/model-provider";
import { ModelSelectionService } from "@harness/model-selection";
import { useModelSelectionSessionSync } from "@harness/model-selection/setups";
import { usePiCodingAgentPreset } from "@harness/pi-coding-agent/setups";
import { PiCompactionService } from "@harness/pi-compaction";
import { RpcServerService } from "@harness/rpc";
import { SecretStorageService } from "@harness/secret-storage";
import { SessionStorageHost, SessionStorageService } from "@harness/session-storage";
import { useSessionStorageRemoveHook } from "@harness/session-storage/setups";
import { SessionDigestService, SessionDigestStore } from "@harness/session-digest";
import { sessionWorkspaceIdField } from "@harness/session-digest/types";
import { SessionManager } from "@harness/session-manager";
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
import { ToolCallService } from "@harness/tool-call";
import { RootServerTransport, ServerTransport } from "@harness/transport";
import {
  InteractionHostService,
  SessionInteractionService,
} from "@harness/user-interaction";
import { WebSearchService } from "@harness/web-search";
import { WorkspaceCatalog } from "@harness/workspace-catalog";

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
  const configuredSecretKey = secretKeyFile ? readFileSync(secretKeyFile) : undefined;

  const scope = Scope.createRoot({ id: "acp-server" });
  try {
    scope.setup(() => {
      useServices([
        [ServerTransport, RootServerTransport],
        RpcServerService,
        StreamServerService,
        StateSyncServerService,
        createDescriptor(SqliteService, { path: dbPath }),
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
        LinkedTree,
        ModelProviderManager,
        ProviderManagerService,
        ModelFavorites,
        WebSearchService,
        AgentPresetRegistry,
        SessionManager,
        SessionStorageHost,
        SessionDigestStore,
        SessionStatusHostService,
        InteractionHostService,
        McpService,
        TerminalService,
      ]);

      inject(SessionManager).hooks.setup.use(({ id }, next) => {
        const digestStore = optionalInject(SessionDigestStore);
        const workspaces = inject(WorkspaceCatalog);
        const cwd = workspaces
          .resolve(digestStore?.digests.get(id)?.get(sessionWorkspaceIdField))
          ?.folders[0]?.trim();
        useServices([
          createDescriptor(CwdService, cwd || undefined),
          createDescriptor(SessionStorageService, { id }),
          createDescriptor(SessionDigestService, { id }),
          ModelSelectionService,
          SkillsService,
          SlashCommandRegistry,
          ToolCallService,
          ChatControlService,
          ChatTranscriptService,
          SessionStatusService,
          SessionInteractionService,
          SessionTitleService,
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
      useModelSelectionSessionSync();
      useSubagentSetupHook();
      useSessionStorageRemoveHook();
      usePiAiModelProviderDefinition();

      const deepSeekApiKey = options.deepSeekApiKey ?? process.env.DEEPSEEK_API_KEY;
      if (deepSeekApiKey) useDeepSeekProvider({ apiKey: deepSeekApiKey });

      usePiCodingAgentPreset();
      useCodexCodingAgentPreset({ defaultModeRequestUserInput: true, multiAgent: true });
      useKimiCodingAgentPreset();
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
