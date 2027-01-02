```ts
// @harness/trajectory/setups
const useTrajectoryHandlers: () => void; // registers TrajectoryStreamContract in a non-draft session scope

class TrajectoryService {
  load(): Promise<TrajectorySnapshot>; // projects current Context and TokenUsage records into TrajectorySnapshot
  subscribe(signal?: AbortSignal): AsyncGenerator<TrajectorySnapshot>; // streams initial and updated TrajectorySnapshot frames
}

// ./ui
class UiTrajectoryService {
  readonly records: ShallowRef<readonly TrajectoryRecord[]>;
  readonly requests: ShallowRef<readonly TrajectoryRequestDetails[]>;
  readonly loading: Ref<boolean>;
  readonly error: ShallowRef<unknown | null>;
  start(): () => void; // subscribes to live TrajectorySnapshot updates
  stop(): void;
}

const TrajectoryPanel: Component;
const TrajectoryView: Component;

// ./workbench
const useTrajectoryPanel: () => void; // registers right-sidebar Trajectory panel and per-session UiTrajectoryService
```
