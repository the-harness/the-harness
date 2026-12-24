```ts
// Extensible: external callers can register custom subagent profiles or pre-run guards via hooks.
interface KimiAgentProfile {
  readonly name: string;
  readonly description: string;
  readonly whenToUse?: string;
  readonly tools?: readonly string[];
  readonly disallowedTools?: readonly string[];
  readonly subagents?: readonly string[];
  readonly readOnly?: boolean;
  readonly roleInstructions?: string;
  readonly promptPrefix?: (cwd: string) => Promise<string>;
}

// Extensible: hooks.setupSubagent, hooks.onStart, and hooks.beforeRun allow extending the subagent lifecycle.
interface KimiSubagentHooks {
  readonly setupSubagent: HookSlot<KimiSubagentSetupContext, void>;
  readonly onStart: HookSlot<KimiSubagentStartContext, Promise<void> | void>;
  readonly beforeRun: HookSlot<KimiSubagentRunGuardInput, string | undefined>;
}

class KimiSubagentService {
  readonly sessionId: SessionId;
  readonly profiles: KimiAgentProfileRegistry;
  readonly hooks: KimiSubagentHooks;
  readonly agentsHost: SyncedValueHost<Record<string, KimiSubagentSnapshot>>;
  readonly tasksHost: SyncedValueHost<KimiTaskSummary[]>;
  configure(options: KimiSubagentServiceOptions): void;
  setupSubagent(ctx: KimiSubagentSetupContext): void;
  launch(options: KimiSubagentRunOptions & { readonly registerTask?: boolean }): Promise<KimiSubagentRunHandle>;
  detach(target?: { readonly toolCallId?: ToolCallId; readonly agentId?: KimiSubagentId }): number;
  stop(agentId: KimiSubagentId, reason?: string): boolean;
  stopTask(taskId: string, reason?: string): Promise<boolean>;
  agentScope(agentId: KimiSubagentId): Scope | undefined;
  loadMessages(agentId: KimiSubagentId, options?: { readonly before?: number; readonly limit?: number }): Promise<ChatMessagesPage>;
  sendMessage(agentId: KimiSubagentId, text: string): Promise<boolean>;
}

const useKimiSubagentTasksCommand: () => void; // registers /tasks slash command
const useKimiSubagentStateSync: () => void; // registers subagent StateSync contract
const useKimiSubagentRpc: () => void; // registers subagent RPC contract
const useKimiSubagentConfig: (options?: KimiSubagentServiceOptions) => void; // configures KimiSubagentService for the current session
const useKimiSubagentPluginProfiles: () => void; // syncs subagent profiles from the plugin registry
const useKimiSubagentExternalHooks: () => void; // attaches external hooks on subagent start
const useKimiSubagentModelsReminder: () => void; // injects subagent_models reminder via ContextInjectionService
const useKimiSubagentBackgroundTaskNotice: () => void; // injects subagent background-task notice via ContextInjectionService when WaitFor is registered
const useAgentTool: () => void; // registers Kimi Agent tool with ToolCallService
```
