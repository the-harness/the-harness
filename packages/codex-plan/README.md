```ts
type CodexCollaborationMode = "default" | "plan";

class CodexPlanService {
  readonly mode: ShallowRef<CodexCollaborationMode>;
  setMode(mode: CodexCollaborationMode): void;
  toggle(): CodexCollaborationMode;
  recordBatchMeta(batch: ContextBatch): void;
}

const extractProposedPlanText: (text: string) => string | undefined; // extracts <proposed_plan> block content

const useCodexPlanSlashCommand: () => void; // registers /plan command
const useCodexPlanStateSync: () => void; // registers Plan StateSync contract
const useCodexPlanRpc: () => void; // registers Plan RPC contract
const useCodexPlanAgentHooks: (options?: CodexPlanHookOptions) => void; // attaches collaboration_mode injection, tool guard, and BatchMeta persistence
```

```ts
// @harness/codex-plan/ui & ./workbench
class UiCodexPlanService {
  readonly currentSession: ComputedRef<UiCodexPlanSession | undefined>;
  forSession(sessionId: SessionId): UiCodexPlanSession | undefined;
}
const useCodexPlanComposerSlot: () => void; // registers Plan composer toggle badge
```
