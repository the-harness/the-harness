```ts
interface CodexCodingAgentOptions {
  readonly instructions?: string; // overrides codex base instructions
  readonly developerInstructions?: string; // appended after base instructions
  readonly compactPrompt?: string; // overrides compaction trigger message
  readonly updatePlan?: boolean; // registers update_plan tool and keeps the plan section in base instructions; default false
  readonly defaultModeRequestUserInput?: boolean; // registers request_user_input in default mode; requires session interaction service
  readonly viewImage?: boolean; // registers view_image tool; default true
  readonly webSearch?: boolean; // registers web_search tool; default true
  readonly includePermissionsInstructions?: boolean; // injects `<permissions instructions>`; default true
  readonly includeCollaborationMode?: boolean; // injects `<collaboration_mode>`; default true
  readonly includeEnvironmentContext?: boolean; // injects `<environment_context>`; default true
  readonly includeEnvironmentContextTime?: boolean; // injects date and timezone; default true
  readonly approvalPolicy?: "on-request" | "never"; // default "never"
  readonly sandboxMode?: "read-only" | "workspace-write" | "danger-full-access"; // default "danger-full-access"
  readonly networkAccess?: boolean; // default true
  readonly writableRoots?: readonly string[];
  readonly projectDocMaxBytes?: number; // project AGENTS.md byte budget; default 32768, 0 disables
  readonly registerTools?: boolean; // registers built-in codex tools and MCP; default true
  readonly automaticPromptUpdates?: boolean; // incremental updates to system sections; default true
  readonly autoCompactTokenLimit?: number; // auto-compaction threshold, capped at 90% of model context window
  readonly multiAgent?: boolean; // registers Codex collaboration tools (@harness/codex-multi-agent); subagents do not register request_user_input; requires SubagentService; default false
  readonly codeMode?: boolean | "code-mode" | "code-mode-only"; // enables QuickJS and registers apply_patch when bound to W (default false)
}

class CodexCodingAgentPreset extends AgentPreset {
  readonly options?: CodexCodingAgentOptions;
  setup(): void; // sets up codex prompt, AGENTS.md context, tools, and compaction in the agent scope
}

const useCodexCodingAgentPreset: (options?: CodexCodingAgentOptions) => void; // @harness/codex-coding-agent/setups: registers the codex preset with AgentPresetRegistry in the current EffectScope

// ./executor
function setup(): void; // bind QuickJS and workspace tools to the same process store per W session
```
