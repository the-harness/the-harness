```ts
type McpServerStatus = "disconnected" | "connecting" | "connected" | "failed" | "disabled" | "needs_auth";

// 可拓展接口：插件或 preset 可挂载 MCP 工具调用与连接钩子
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

function useMcp(): void; // 在当前 EffectScope 中将 McpService 的工具响应式挂载到 ToolCallService
function useMcpHandlers(): void; // 注册 MCP RPC 与 StateSync 处理器
function useMcpConfigFiles(options?: UseMcpConfigFilesOptions): void; // 加载并监听本地 .mcp.json / mcp.json 配置文件
```

```ts
class UiMcpService {
  readonly servers: ShallowRef<readonly McpServerSnapshot[]>;
  readonly loading: Ref<boolean>;
  readonly loaded: Ref<boolean>;
  readonly error: Ref<string>;
  readonly busyIds: ShallowRef<ReadonlySet<string>>;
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

function useMcpWorkbench(): void; // 挂载 UiMcpService、MCP 设置页、工作台命令与状态栏指示器
```
