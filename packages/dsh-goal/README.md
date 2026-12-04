```ts
class DshGoalService {
  readonly state: ShallowRef<DshGoalSnapshot | null>;
  readonly inGoalRound: boolean;
  getSnapshot(): { goal: DshGoalRecord | null; activation?: "armed" | "disarmed" }; // 读取当前目标快照
  create(objective: string, maxGoalRounds?: number): { goal: DshGoalRecord; activation: "armed" | "disarmed" }; // 创建持久目标
  update(input: UpdateGoalInput): { goal: DshGoalRecord; activation: "armed" | "disarmed" }; // 更新目标状态与修订号
}

function useDshGoal(options?: {
  readonly defaultMaxRounds?: number;
  readonly blockedAfterConsecutiveRounds?: number;
}): void; // 注册目标管理工具、自动续轮驱动与 /goal 命令
```
