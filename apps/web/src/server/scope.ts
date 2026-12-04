import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { AccessTokenService } from "@harness/access-token";
import { ConfiguredAcpAgents, useAcpAgentHandlers } from "@harness/configured-acp-agents";
import { AgentPresetRegistry } from "@harness/agent-preset";
import { useChatSessions } from "@harness/chat-session";
import { useCodexCodingAgentPreset } from "@harness/codex-coding-agent";
import { useDshCodingAgentPreset } from "@harness/dsh-coding-agent";
import { KimiExternalHooksService } from "@harness/kimi-external-hooks";
import {
  ConfiguredModelProviders,
  useConfiguredModelProviderHandlers,
} from "@harness/configured-model-providers";
import { useDeepSeekProvider } from "@harness/deepseek";
import { createDescriptor, createRootScope, CurrentScope, defineSetup, inject, useServices, type Scope } from "@harness/di";
import { ImageProcessorService } from "@harness/image-processor";
import { ImageStorageService, useImageHandlers } from "@harness/image-storage";
import { LinkedTree } from "@harness/linked-tree";
import { LlmProvider, LlmService } from "@harness/llm";
import { McpService, useMcpConfigFiles, useMcpHandlers } from "@harness/mcp";
import { ScriptedMockLlmProvider } from "@harness/mock-llm";
import { ModelFavorites, useModelFavoritesHandlers } from "@harness/model-favorites";
import { ModelProviderManager } from "@harness/model-provider";
import { useKimiCodingAgentPreset } from "@harness/kimi-coding-agent";
import { useKimiGoalHandlers } from "@harness/kimi-goal";
import { KimiPluginRegistry, useKimiPluginContributions, useKimiPluginsHandlers, useKimiPluginSource } from "@harness/kimi-plugins";
import { useKimiSubagentHandlers } from "@harness/kimi-subagent";
import { useKimiSwarmHandlers } from "@harness/kimi-swarm";
import { useKimiTowerHandlers } from "@harness/kimi-tower";
import { usePiCodingAgentPreset } from "@harness/pi-coding-agent";
import { pluginsScope } from "@harness/plugins/types";
import { PluginService, usePluginsHandlers } from "@harness/plugins";
import { useNpmPluginSource } from "@harness/plugins-npm";
import { RpcServerService } from "@harness/rpc";
import { SecretStorageService } from "@harness/secret-storage";
import { SessionArchiveService, useSessionArchiveHandlers } from "@harness/session-archive";
import { SessionCatalog } from "@harness/session-catalog";
import { SessionTitleService } from "@harness/session-title";
import { SessionManager } from "@harness/session-manager";
import { useSessionForks } from "@harness/session-fork";
import { useSidechats } from "@harness/sidechat";
import { useSubagents } from "@harness/subagent";
import { SqliteService } from "@harness/sqlite";
import { StateSyncServerService } from "@harness/state-sync";
import { SessionDigestStore } from "@harness/session-digest";
import {
  recoverSessionStatuses,
  SessionStatusHostService,
  useSessionStatusHandlers,
} from "@harness/session-status";
import { StreamServerService } from "@harness/stream";
import {
  InteractionHostService,
  SessionInteractionService,
  useInteractionHandlers,
} from "@harness/user-interaction";
import { TerminalService } from "@harness/terminal";
import { useTerminalHandlers } from "@harness/terminal/handlers";
import { RootServerTransport, ServerTransport } from "@harness/transport";
import { useChatHandlers } from "@harness/chat-session/handlers";
import { useSkillsHandlers } from "@harness/skills/handlers";
import { useSlashCommandsHandlers } from "@harness/slash-commands/handlers";
import { webPluginEntry } from "@harness/plugins/web-entry";
import { useFilePickerHandlers } from "@harness/workspace-fs/file-picker";
import { useSessionsHandlers } from "@harness/session-manager/handlers";
import { useWorkspaceHandlers, WorkspaceFsService } from "@harness/workspace-fs";
import { ScratchWorkspaceService, useScratchWorkspaceHandlers } from "@harness/scratch-workspace";
import { ExtensionHostService, useExtHostHandlers } from "@harness/vscode-ext-host";
import { WorkspaceCatalog } from "@harness/workspace-catalog";
import { onScopeDispose } from "reactivity";
import { resolveWebDatabaseOptions } from "./database.ts";
import { createPluginLoader } from "./plugin-loader.ts";

export interface ServerOptions {
  readonly accessToken?: AccessTokenService;
  readonly database?: SqliteService;
  readonly extensionHostWorkerPath?: string;
  readonly deepSeekApiKey?: string;
  readonly mockLlm?: boolean;
  readonly loadWebPluginEntry?: (path: string) => Promise<string>;
}

export function createServerScope(options: ServerOptions = {}) {
  const scope = createRootScope({ id: "web-server" });
  try {
    // Production watchers can report an initial route error without propagating it.
    let registering = true;
    let failure: { error: unknown } | undefined;
    scope.setup(() => {
      try {
        useServer(options);
      } catch (error) {
        if (registering) failure = { error };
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

export function getPluginWebEntry(scope: Scope, revision: string): string | undefined {
  if (scope.isDisposed) return undefined;
  const entry = scope.children.get(pluginsScope)?.get(PluginService).readEntry(webPluginEntry, revision);
  return typeof entry === "string" ? entry : undefined;
}

export function useServer(options: ServerOptions = {}): void {
  const dbPath = process.env["HARNESS_CHAT_DB"] ?? ".harness/chat.db";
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
      resolve(dirname(dbPath === ":memory:" ? ".harness/chat.db" : dbPath), "attachments"),
    ),
    WorkspaceFsService,
    WorkspaceCatalog,
    ScratchWorkspaceService,
    SessionCatalog,
    SessionArchiveService,
    LinkedTree,
    ModelProviderManager,
    ConfiguredModelProviders,
    ConfiguredAcpAgents,
    ModelFavorites,
    LlmService,
    AgentPresetRegistry,
    SessionManager,
    SessionDigestStore,
    SessionStatusHostService,
    InteractionHostService,
    McpService,
    KimiPluginRegistry,
    createDescriptor(ExtensionHostService, { workerPath: options.extensionHostWorkerPath }),
    TerminalService,
  ]);

  inject(SessionManager).useSessionSetup(({ id }) => {
    useServices([
      KimiExternalHooksService,
      createDescriptor(SessionInteractionService, id),
      createDescriptor(SessionTitleService, id),
    ]);
  });
  useChatSessions();
  useSubagents();
  useKimiPluginContributions();
  usePlugins(
    resolve(dirname(dbPath === ":memory:" ? ".harness/chat.db" : dbPath), "plugins"),
    options.loadWebPluginEntry,
  );
  useProviders(options);
  useHandlers();
}

const usePlugins = defineSetup((
  directory: string,
  loadWebPluginEntry: NonNullable<ServerOptions["loadWebPluginEntry"]> = async (path) =>
    (await import("./plugin-build.ts")).bundleWebPluginEntry(path),
) => {
  const loader = createPluginLoader();
  const scope = inject(CurrentScope).createChild({ id: pluginsScope });
  onScopeDispose(() => {
    scope.dispose();
    loader.close();
  });
  scope.provideAll([
    [ServerTransport, inject(ServerTransport).childScope(pluginsScope)],
    RpcServerService,
    StreamServerService,
    StateSyncServerService,
    createDescriptor(PluginService, {
      load: loader.load,
      entries: {
        [webPluginEntry]: {
          conditions: ["browser", "import"],
          load: loadWebPluginEntry,
        },
      },
    }),
  ]);
  scope.setup(() => {
    usePluginsHandlers();
    useNpmPluginSource({ directory });
    useKimiPluginSource({ directory: resolve(directory, "kimi") });
    useKimiPluginsHandlers();
  });
});

const useProviders = defineSetup(({ deepSeekApiKey, mockLlm }: ServerOptions) => {
  // Browser e2e tests run against a model that answers once and then holds the run until it is stopped.
  if (mockLlm) {
    const provider = inject(ModelProviderManager).create({ id: "mock" });
    onScopeDispose(() => provider.dispose());
    provider.provide(
      LlmProvider,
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
  useSessionsHandlers();
  usePiCodingAgentPreset();
  useCodexCodingAgentPreset({ defaultModeRequestUserInput: true, multiAgent: true });
  useDshCodingAgentPreset();
  useInteractionHandlers();
  useKimiSubagentHandlers();
  useKimiSwarmHandlers();
  useKimiTowerHandlers();
  useKimiGoalHandlers();
  useKimiCodingAgentPreset();
  useWorkspaceHandlers();
  useScratchWorkspaceHandlers();
  useFilePickerHandlers();
  useSessionArchiveHandlers();
  useSessionForks();
  useSidechats();
  useSessionStatusHandlers();
  useConfiguredModelProviderHandlers();
  useAcpAgentHandlers();
  useModelFavoritesHandlers();
  useChatHandlers();
  useSkillsHandlers();
  useSlashCommandsHandlers();
  useExtHostHandlers();
  useMcpHandlers();
  useMcpConfigFiles();
  useImageHandlers();
  useTerminalHandlers();
});
