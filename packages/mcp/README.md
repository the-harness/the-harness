```ts
type McpServerStatus = "disconnected" | "connecting" | "connected" | "failed" | "disabled" | "needs_auth";


type SaveMcpServer = {
  id: string;
  name: string;
  enabled?: boolean;
  startupTimeoutMs?: number;
  toolTimeoutMs?: number;
  enabledTools?: readonly string[];
  disabledTools?: readonly string[];
  revision?: string;
} & (
  | {
      transport: "stdio";
      command: string;
      args?: readonly string[];
      cwd?: string;
      env?: Record<string, string>;
      preserveEnvKeys?: readonly string[]; // preserves existing values for the same config and revision; explicit values in env take precedence
    }
  | {
      transport: "http" | "sse";
      url: string;
      headers?: Record<string, string>;
      preserveHeaderKeys?: readonly string[]; // same as preserveEnvKeys, restricted to the same origin
      authMode?: "none" | "bearer" | "oauth";
      bearerToken?: string;
      clearBearerToken?: boolean;
      oauth?: {
        clientId?: string;
        clientSecret?: string;
        clearClientSecret?: boolean;
        scopes?: readonly string[];
        callbackPort?: number;
      };
    }
);
type TestMcpServer = SaveMcpServer & { existingId?: string }; // existingId, id, and revision must match when preserving values

// Extensible: plugins or presets can attach MCP tool-call and connection hooks
interface McpHooks {
  readonly beforeToolCall: HookSlot<McpToolCallInput, Promise<unknown>>;
  readonly afterServerConnect: HookSlot<McpServerSnapshot>;
}

class McpService {
  readonly hooks: McpHooks;
  readonly servers: ComputedRef<readonly McpServerConfig[]>;
  readonly snapshots: ComputedRef<readonly McpServerSnapshot[]>;
  readonly tools: ComputedRef<readonly McpToolInfo[]>;
  readonly toolDefinitions: ComputedRef<readonly ToolDefinition[]>;
  readonly revisionHost: SyncedValueHost<string>;
  registerServer(config: McpServerConfig): () => void;
  unregisterServer(id: string): void;
  saveServer(input: SaveMcpServer): McpServerSnapshot;
  removeServer(id: string, revision: string): void;
  setEnabled(id: string, enabled: boolean): Promise<McpServerSnapshot>;
  getStatus(id: string): McpServerStatus;
  getSnapshot(id: string): McpServerSnapshot | undefined;
  connect(serverId: string): Promise<void>;
  disconnect(serverId: string): Promise<void>;
  reconnect(serverId: string): Promise<void>;
  connectAndSnapshot(id: string): Promise<McpServerSnapshot>;
  disconnectAndSnapshot(id: string): Promise<McpServerSnapshot>;
  reconnectAndSnapshot(id: string): Promise<McpServerSnapshot>;
  testConnection(input: TestMcpServer): Promise<McpTestResult>;
  beginOAuth(serverId: string): Promise<BeginMcpOAuthResult>;
  cancelOAuth(serverId: string): void;
  signOutOAuth(serverId: string): Promise<void>;
  refreshTools(serverId: string): Promise<readonly McpToolInfo[]>;
  listTools(serverId: string): Promise<readonly McpToolInfo[]>;
  listResources(serverId: string): Promise<readonly McpResourceInfo[]>;
  readResource(serverId: string, uri: string): Promise<McpReadResourceResult>;
  listPrompts(serverId: string): Promise<readonly McpPromptInfo[]>;
  getPrompt(serverId: string, name: string, args?: Record<string, string>): Promise<McpGetPromptResult>;
  callTool(serverId: string, rawName: string, args?: Record<string, unknown>, signal?: AbortSignal): Promise<unknown>;
  dispose(): Promise<void>;
}

function useMcp(): void; // reactively mounts McpService tools onto ToolCallService in the current EffectScope
function useMcpConfigFiles(options?: UseMcpConfigFilesOptions): void; // loads and watches local .mcp.json / mcp.json config files
function useMcpStateSyncHandlers(): void; // registers MCP StateSync handlers
function useMcpRpcHandlers(): void; // registers MCP RPC handlers
```

```ts
class UiMcpService {
  readonly servers: ShallowRef<readonly McpServerSnapshot[]>;
  readonly loading: Ref<boolean>;
  readonly loaded: Ref<boolean>;
  readonly error: Ref<string>;
  readonly busyIds: ShallowRef<ReadonlySet<string>>;
  readonly authUrls: ShallowRef<ReadonlyMap<string, string>>; // current authorization URLs for continuing login when popups are blocked
  readonly connectedCount: ComputedRef<number>;
  readonly enabledCount: ComputedRef<number>;
  readonly needsAuthCount: ComputedRef<number>;
  refresh(): Promise<void>;
  save(input: SaveMcpServer): Promise<McpServerSnapshot>;
  remove(id: string, revision: string): Promise<void>;
  setEnabled(id: string, enabled: boolean): Promise<void>;
  connect(id: string): Promise<void>;
  disconnect(id: string): Promise<void>;
  reconnect(id: string): Promise<void>;
  test(input: TestMcpServer): Promise<McpTestResult>;
  beginOAuth(id: string): Promise<void>;
  cancelOAuth(id: string): Promise<void>;
  signOutOAuth(id: string): Promise<void>;
  listResources(id: string): Promise<readonly McpResourceInfo[]>;
  listPrompts(id: string): Promise<readonly McpPromptInfo[]>;
}

function useMcpConversationsSetting(): void; // registers the MCP setting row in Conversations settings
function useMcpSettingsPanel(): void; // registers the MCP Servers settings panel
function useManageMcpServersCommand(): void; // registers the command to open MCP settings
function useRefreshMcpServersCommand(): void; // registers the command to refresh MCP servers
function useMcpStatusBarItem(): void; // registers the MCP status bar indicator

// @harness/mcp/ptc
const useMcpPtcNamespace: () => void; // registers Mcp namespace on PtcService with inlineBudget and on-demand discovery
```
