```ts
class DshTeamService {
  readonly enabled: ComputedRef<boolean>;
  setEnabled(value: boolean): void; // enables or disables Agent Team mode
  createTask(input: CreateTeamTaskInput): NamedTaskView; // creates a shared task
  listTasks(filter?: ListTeamTasksFilter): { tasks: NamedTaskView[]; nextCursor?: number }; // lists shared tasks
  getTask(taskId: string): NamedTaskView; // gets details for a single shared task
  updateTask(input: UpdateTeamTaskInput): NamedTaskView; // CAS-updates shared task status or owner
}

const useDshTeamSlashCommand: () => void; // registers /team command
const useTeamTaskCreateTool: () => void; // registers team_task_create tool
const useTeamTaskListTool: () => void; // registers team_task_list tool
const useTeamTaskGetTool: () => void; // registers team_task_get tool
const useTeamTaskUpdateTool: () => void; // registers team_task_update tool
```
