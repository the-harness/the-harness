```ts
// 可拓展 interface：外部可通过 hooks 注册自定义子代理 profile、上下文设置或运行前置校验。
interface KimiAgentProfile {
  readonly name: string;
  readonly description: string;
  readonly whenToUse?: string;
  readonly tools?: readonly string[];
  readonly disallowedTools?: readonly string[];
  readonly subagents?: readonly string[];
  readonly readOnly?: boolean;
  readonly pinnedAutoPermission?: boolean;
  readonly roleInstructions?: string;
  readonly promptPrefix?: (cwd: string) => Promise<string>;
}

// 可拓展 interface：hooks.setupSubagent 与 hooks.beforeRun 允许扩展子代理生命周期。
interface KimiSubagentHooks {
  readonly setupSubagent: HookSlot<KimiSubagentSetupContext, void>;
  readonly beforeRun: HookSlot<KimiSubagentRunGuardInput, string | undefined>;
}

class KimiSubagentService {
  readonly sessionId: string;
  readonly profiles: KimiAgentProfileRegistry;
  readonly hooks: KimiSubagentHooks;
  readonly agentsHost: SyncedValueHost<Record<string, KimiSubagentSnapshot>>;
  readonly tasksHost: SyncedValueHost<KimiTaskSummary[]>;
  configure(options: KimiSubagentServiceOptions): void;
  launch(options: KimiSubagentRunOptions & { readonly registerTask?: boolean }): Promise<KimiSubagentRunHandle>;
  detach(target?: { readonly toolCallId?: string; readonly agentId?: string }): number;
  stop(agentId: string, reason?: string): boolean;
  agentScope(agentId: string): Scope | undefined;
  loadMessages(agentId: string, options?: { readonly before?: number; readonly limit?: number }): Promise<ChatMessagesPage>;
  sendMessage(agentId: string, text: string): Promise<boolean>;
}

function useKimiSubagentHandlers(options?: KimiSubagentServiceOptions): void; // 在 SessionManager 中装配子代理服务与同步契约
function useKimiSubagent(options?: KimiSubagentServiceOptions): KimiSubagentService; // 配置当前会话的 KimiSubagentService
function useAgentTool(): void; // 向 ToolCallService 注册 Kimi Agent 工具
```
