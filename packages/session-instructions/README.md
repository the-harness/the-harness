```ts
class SessionInstructionsService { // root service; persisted in the workspace_instructions table
  readonly instructions: ComputedRef<Readonly<Record<string, string>>>; // instructions by workspace ID
  get(workspaceId: WorkspaceId): string;
  set(workspaceId: WorkspaceId, instructions: string): void; // empty text removes the entry
}

// @harness/session-instructions/setups
const useSessionInstructionsSource: () => void; // in a non-draft session: injects the workspace's extra folders and instructions as a context source
const useSessionInstructionsRpcHandlers: () => void; // registers SessionInstructionsRpcContract
const useSessionInstructionsStateSyncHandlers: () => void; // registers SessionInstructionsStateSyncContract

// @harness/session-instructions/contract
const SessionInstructionsRpcContract: RpcContract<{
  set: { workspaceId: WorkspaceId; instructions: string } => void;
}>;
const SessionInstructionsStateSyncContract: StateSyncContract<{
  instructions: StateSyncValueEndpoint<Record<string, string>>; // read-only, by workspace ID
}>;

// @harness/session-instructions/ui
const WorkspaceInstructionsSetting: Component; // instructions row for the workspace settings editor; talks to the workspace's harness

// @harness/session-instructions/workbench
const useWorkspaceInstructionsSetting: () => void; // contributes WorkspaceInstructionsSetting to WorkspaceSettingsSlot
```
