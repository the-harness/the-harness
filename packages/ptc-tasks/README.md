```ts
type PtcTaskStatus = "running" | "completed" | "failed" | "aborted";

interface PtcTask {
  readonly id: string;
  readonly description: string;
  readonly status: PtcTaskStatus;
  readonly result?: unknown;
  readonly error?: string;
}

type PtcTaskFn = (
  report: (data: unknown, notify?: boolean) => void,
  signal: AbortSignal,
) => Promise<unknown>;

class PtcTasksService {
  start(description: string, fn: PtcTaskFn): string;
  adopt(description: string, completion: Promise<unknown>, onAbort?: () => void): string;
  get(id: string): PtcTask | undefined;
  list(): readonly PtcTask[];
  abort(id: string): void;
}

// @harness/ptc-tasks/setups
const usePtcTasksServices: () => void;

// @harness/ptc-tasks/ptc
const usePtcTasksNamespace: () => void;
```
