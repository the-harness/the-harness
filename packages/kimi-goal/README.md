```ts
class KimiGoalService {
  readonly sessionId: string;
  readonly goalHost: SyncedValueHost<GoalSnapshot | null>;
  readonly goal: GoalSnapshot | null;
  createGoal(input: CreateGoalInput & { readonly replace?: boolean }): GoalSnapshot;
  pauseGoal(reason?: string): GoalSnapshot | null;
  resumeGoal(options?: { readonly triggerTurn?: boolean }): GoalSnapshot | null;
  markComplete(reason?: string): GoalSnapshot | null;
  markBlocked(reason?: string): GoalSnapshot | null;
  cancelGoal(reason?: string): GoalSnapshot | null;
  updateBudget(input: UpdateGoalBudgetInput): GoalSnapshot | null;
  mountAgentHooks(): void;
}

class GoalSlashCommand extends BuiltinSlashCommand {}

function useKimiGoalHandlers(): void; // 在 SessionManager 中装配 KimiGoalService 与 StateSync / RPC
function useKimiGoal(): KimiGoalService; // 注册 Goal 工具集并挂载轮次钩子
function useKimiGoalTools(): void; // 注册 CreateGoal / GetGoal / UpdateGoal / SetGoalBudget 工具
```

```ts
interface UiKimiGoalSession {
  readonly sessionId: string;
  readonly goal: ComputedRef<GoalSnapshot | null>;
  pauseGoal(reason?: string): Promise<GoalSnapshot | null>;
  resumeGoal(): Promise<GoalSnapshot | null>;
  cancelGoal(reason?: string): Promise<GoalSnapshot | null>;
}

class UiKimiGoalService {
  readonly currentSession: ComputedRef<UiKimiGoalSession | undefined>;
  forSession(sessionId: string): UiKimiGoalSession | undefined;
}

function useKimiGoalWorkbench(): void; // 在工作台注册 Goal 状态服务与输入框徽章槽位
```
