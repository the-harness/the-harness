```ts
const useCodexMultiAgentIdleHook: () => void; // delivers FINAL_ANSWER to the parent session when a subagent's output goes quiet
const useCodexMultiAgentBatchMessagesHook: () => void; // registers role injection and envelope formatting hook
const useSpawnAgentTool: () => void; // registers spawn_agent tool
const useCodexSendMessageTool: () => void; // registers send_message tool
const useFollowupTaskTool: () => void; // registers followup_task tool
const useCodexWaitAgentTool: () => void; // registers wait_agent tool
const useInterruptAgentTool: () => void; // registers interrupt_agent tool
const useCodexListAgentsTool: () => void; // registers list_agents tool
isCodexSubagent(): boolean // whether the current session is a subagent

type CodexAgentStatus = "pending_init" | "running" | "interrupted" | "shutdown" | "not_found" | { completed: string | null } | { errored: string };
```
