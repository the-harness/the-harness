```ts
type CodexCollaborationMode = "default" | "plan";

class CodexPlanService {
  readonly mode: SyncedValueHost<CodexCollaborationMode>;
  setMode(mode: CodexCollaborationMode): void;
  toggle(): CodexCollaborationMode;
}

const extractProposedPlanText: (text: string) => string | undefined; // extracts <proposed_plan> block content

const useCodexPlanSlashCommand: () => void; // registers /plan command
const useCodexPlanStateSync: () => void; // registers Plan StateSync contract
const useCodexPlanRpc: () => void; // registers Plan RPC contract
const useCodexPlanCollaborationModeSource: () => void; // registers codex:fragment:collaboration_mode on ContextInjectionService
const useCodexPlanToolExecuteHook: (options?: CodexPlanHookOptions) => void; // enforces plan-mode tool guards on ToolCallService.hooks.execute
```

```ts
// @harness/codex-plan/ui & ./workbench
class UiCodexPlanService { // provided in chat scopes
  readonly mode: ComputedRef<CodexCollaborationMode | undefined>;
  setMode(mode: CodexCollaborationMode): Promise<void>;
}
const useCodexPlanComposerSlot: () => void; // registers UiCodexPlanService and Plan composer toggle badge in the current chat scope
```
