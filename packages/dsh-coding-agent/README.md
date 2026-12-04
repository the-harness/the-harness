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
  setup(): void; // 在当前会话中挂载 DSH 普通模式的提示词、工具、子代理、团队、Plan、Goal 与压缩管线
}

function useDshCodingAgentPreset(options?: DshCodingAgentOptions): void; // 向 AgentPresetRegistry 注册 dsh preset
```
