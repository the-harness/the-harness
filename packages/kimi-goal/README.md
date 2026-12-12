```ts
class KimiGoalService {
  readonly sessionId: SessionId;
  readonly goalHost: SyncedValueHost<GoalSnapshot | null>;
  readonly goal: GoalSnapshot | null;
  createGoal(input: CreateGoalInput & { readonly replace?: boolean }): GoalSnapshot;
  pauseGoal(reason?: string): GoalSnapshot | null;
  resumeGoal(options?: { readonly triggerTurn?: boolean }): GoalSnapshot | null;
  markComplete(reason?: string): GoalSnapshot | null;
  markBlocked(reason?: string): GoalSnapshot | null;
  cancelGoal(reason?: string): GoalSnapshot | null;
  updateBudget(input: UpdateGoalBudgetInput): GoalSnapshot | null;
}

class GoalSlashCommand extends BuiltinSlashCommand {}

const useKimiGoalSlashCommand: () => void; // registers /goal slash command
const useKimiGoalStateSync: () => void; // registers Goal StateSync contract
const useKimiGoalRpc: () => void; // registers Goal RPC contract
const useCreateGoalTool: () => void; // registers CreateGoal tool
const useGetGoalTool: () => void; // registers GetGoal tool
const useUpdateGoalTool: () => void; // registers UpdateGoal tool
const useSetGoalBudgetTool: () => void; // registers SetGoalBudget tool
const useKimiGoalAgentHooks: () => void; // attaches Goal round hooks
```

```ts
interface UiKimiGoalSession {
  readonly sessionId: SessionId;
  readonly goal: ComputedRef<GoalSnapshot | null>;
  pauseGoal(reason?: string): Promise<GoalSnapshot | null>;
  resumeGoal(): Promise<GoalSnapshot | null>;
  cancelGoal(reason?: string): Promise<GoalSnapshot | null>;
}

class UiKimiGoalService {
  readonly currentSession: ComputedRef<UiKimiGoalSession | undefined>;
  forSession(sessionId: SessionId): UiKimiGoalSession | undefined;
}

const useKimiGoalComposerSlot: () => void; // registers Goal composer badge slot
```
