```ts
class DshSubagentService {
  readonly isSubagent: boolean;
  readonly depth: number;
  readonly maxDepth: number;
  readonly maxActiveSubagents: number;
  identityContext(options?: { readonly teamEnabled?: boolean }): string; // builds subagent:identity runtime context
  delegationContext(): string | undefined; // subagent permissions and message attribution notice
  depthContext(toolName: string): string | undefined; // notice when max delegation depth is reached
  waitForTreeWork(): Promise<void>; // waits until all subagents in the same delegation tree are idle or this service is disposed
}

const useDshSubagentToolCallTrackingHook: () => void; // registers subagent tool-call tracking hook
const useDshSubagentBatchInputClearingHook: () => void; // registers hook that clears tracking state on new input
const useDshSubagentIdleHook: () => void; // delivers the settlement notice to the parent session when a subagent's output goes quiet
const useDshSubagentBatchMessagesHook: () => void; // registers AgentMail batch formatting hook
const useSubagentTool: () => void; // registers subagent tool
const useSubagentForkTool: () => void; // registers subagent_fork tool
const useSendMessageTool: () => void; // registers send_message tool
const useListAgentsTool: () => void; // registers list_agents tool
const useWaitAgentTool: () => void; // registers wait_agent tool
const useListSubagentModelsTool: () => void; // registers list_subagent_models tool
```
