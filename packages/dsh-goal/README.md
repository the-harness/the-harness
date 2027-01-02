```ts
class DshGoalService {
  readonly state: ComputedRef<DshGoalSnapshot | null>;
  readonly inGoalRound: boolean;
  create(objective: string, maxGoalRounds?: number): { goal: DshGoalRecord; activation: "armed" | "disarmed" }; // creates a persistent goal
  update(input: UpdateGoalInput): { goal: DshGoalRecord; activation: "armed" | "disarmed" }; // updates goal state and revision
}

const useDshGoalSlashCommand: () => void; // registers /goal command
const useGetGoalTool: () => void; // registers get_goal tool
const useCreateGoalTool: () => void; // registers create_goal tool
const useUpdateGoalTool: () => void; // registers update_goal tool
const useDshGoalRoundDriver: () => void; // registers auto-continuation round driver hook
```
