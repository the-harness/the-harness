```ts
useCodexMultiAgent(): void // 在 agent setup 中注册 Codex MultiAgentV2 协作工具（spawn_agent、send_message、followup_task、wait_agent、interrupt_agent、list_agents），注入角色与模式提示，把 AgentMailMessage 以 assistant 信封交给模型，并在子 agent 的 run 结束时向父 agent 投递 FINAL_ANSWER；依赖 SubagentService
isCodexSubagent(): boolean // 当前会话是否为子 agent

type CodexAgentStatus = "pending_init" | "running" | "interrupted" | "not_found" | { completed: string | null } | { errored: string };
```
