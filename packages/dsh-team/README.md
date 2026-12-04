```ts
class DshTeamService {
  readonly enabled: ShallowRef<boolean>;
  setEnabled(value: boolean): void; // 开启或关闭 Agent Team 模式
  createTask(input: CreateTeamTaskInput): NamedTaskView; // 创建共享任务
  listTasks(filter?: ListTeamTasksFilter): { tasks: NamedTaskView[]; nextCursor?: number }; // 列出共享任务
  getTask(taskId: string): NamedTaskView; // 获取单个共享任务详情
  updateTask(input: UpdateTeamTaskInput): NamedTaskView; // CAS 更新共享任务状态或归属
}

function useDshTeam(options?: { readonly defaultEnabled?: boolean }): void; // 注册团队任务工具与 /team 命令
```
