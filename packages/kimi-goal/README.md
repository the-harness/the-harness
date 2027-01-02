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
const useKimiGoalTurnWatch: () => void; // starts a goal turn when AgentLoop.isRunning transitions to true
const useKimiGoalIdleHook: () => void; // reports turn end to KimiGoalService on ChatControlService.hooks.idle
const useKimiGoalPrepareMessagesHook: () => void; // injects goal turn reminders on ModelInput.hooks.build
const useKimiGoalHandleOutputHook: () => void; // records turn token usage on AgentLoop.hooks.handleOutput
```

```ts
class UiKimiGoalService { // provided in chat scopes
  readonly goal: ComputedRef<GoalSnapshot | null>;
  pauseGoal(reason?: string): Promise<GoalSnapshot | null>;
  resumeGoal(): Promise<GoalSnapshot | null>;
  cancelGoal(reason?: string): Promise<GoalSnapshot | null>;
}

const useKimiGoalComposerSlot: () => void; // registers UiKimiGoalService and Goal composer badge slot in the current chat scope
```
