```ts
interface DshCodingAgentOptions {
  readonly personaPrefix?: string;
  readonly personaSuffix?: string;
  readonly sandboxMode?: "read-only" | "workspace-write" | "danger-full-access";
  readonly approvalPolicy?: "ask" | "never";
  readonly agentTeam?: boolean;
  readonly registerTools?: boolean;
  readonly maxSubagentDepth?: number;
  readonly maxActiveSubagents?: number;
  readonly maxGoalRounds?: number;
  readonly blockedAfterConsecutiveRounds?: number;
}

class DshCodingAgentPreset extends AgentPreset {
  readonly options?: DshCodingAgentOptions;
  setup(): void; // mounts DSH default-mode prompts, tools, subagents, team, Plan, Goal, and compaction pipeline in the current session
}

const useDshCodingAgentPreset: (options?: DshCodingAgentOptions) => void; // @harness/dsh-coding-agent/setups: registers the dsh preset with AgentPresetRegistry
```
