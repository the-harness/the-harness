import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { AgentPresetRegistry } from "@harness/agent-preset";
import { useChatSessions } from "@harness/chat-session";
import { useCodexCodingAgentPreset } from "@harness/codex-coding-agent";
import { ConfiguredModelProviders } from "@harness/configured-model-providers";
import { useDeepSeekProvider } from "@harness/deepseek";
import { createDescriptor, createRootScope, inject, useServices, type Scope } from "@harness/di";
import { ImageProcessorService } from "@harness/image-processor";
import { ImageStorageService } from "@harness/image-storage";
import { useKimiCodingAgentPreset } from "@harness/kimi-coding-agent";
import { useKimiGoalHandlers } from "@harness/kimi-goal";
import { useKimiSubagentHandlers } from "@harness/kimi-subagent";
import { useKimiSwarmHandlers } from "@harness/kimi-swarm";
import { useKimiTowerHandlers } from "@harness/kimi-tower";
import { LinkedTree } from "@harness/linked-tree";
import { LlmService } from "@harness/llm";
import { McpService } from "@harness/mcp";
import { ModelFavorites } from "@harness/model-favorites";
import { ModelProviderManager } from "@harness/model-provider";
import { usePiCodingAgentPreset } from "@harness/pi-coding-agent";
import { RpcServerService } from "@harness/rpc";
import { SecretStorageService } from "@harness/secret-storage";
import { SessionArchiveService } from "@harness/session-archive";
import { SessionCatalog } from "@harness/session-catalog";
import { SessionDigestStore } from "@harness/session-digest";
import { SessionManager } from "@harness/session-manager";
import {
  recoverSessionStatuses,
  SessionStatusHostService,
} from "@harness/session-status";
import { SessionTitleService } from "@harness/session-title";
import { SqliteService } from "@harness/sqlite";
import { StateSyncServerService } from "@harness/state-sync";
import { StreamServerService } from "@harness/stream";
import { useSubagents } from "@harness/subagent";
import { TerminalService } from "@harness/terminal";
import { RootServerTransport, ServerTransport } from "@harness/transport";
import {
  InteractionHostService,
  SessionInteractionService,
} from "@harness/user-interaction";
import { WorkspaceCatalog } from "@harness/workspace-catalog";

export interface AcpScopeOptions {
  readonly dbPath?: string;
  readonly deepSeekApiKey?: string;
}

export function createAcpScope(options: AcpScopeOptions = {}): Scope {
  const dbPath = options.dbPath ?? process.env.HARNESS_CHAT_DB ?? ".harness/chat.db";
  if (dbPath !== ":memory:") mkdirSync(dirname(dbPath), { recursive: true });

  const secretKeyFile = process.env.HARNESS_SECRET_STORAGE_KEY_FILE;
  const configuredSecretKey = secretKeyFile ? readFileSync(secretKeyFile) : undefined;

  const scope = createRootScope({ id: "acp-server" });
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
          join(dirname(dbPath === ":memory:" ? ".harness/chat.db" : dbPath), "attachments"),
        ),
        WorkspaceCatalog,
        SessionCatalog,
        SessionArchiveService,
        LinkedTree,
        ModelProviderManager,
        ConfiguredModelProviders,
        ModelFavorites,
        LlmService,
        AgentPresetRegistry,
        SessionManager,
        SessionDigestStore,
        SessionStatusHostService,
        InteractionHostService,
        McpService,
        TerminalService,
      ]);

      inject(SessionManager).useSessionSetup(({ id }) => {
        useServices([
          createDescriptor(SessionInteractionService, id),
          createDescriptor(SessionTitleService, id),
        ]);
      });
      useChatSessions();
      useSubagents();

      const deepSeekApiKey = options.deepSeekApiKey ?? process.env.DEEPSEEK_API_KEY;
      if (deepSeekApiKey) useDeepSeekProvider({ apiKey: deepSeekApiKey });

      usePiCodingAgentPreset();
      useCodexCodingAgentPreset({ defaultModeRequestUserInput: true, multiAgent: true });
      useKimiSubagentHandlers();
      useKimiSwarmHandlers();
      useKimiTowerHandlers();
      useKimiGoalHandlers();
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
