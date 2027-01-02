import { Context, type ContextEntry } from "@harness/context";
import { inject, optionalInject } from "@harness/di";
import { SessionTokenUsageService } from "@harness/token-usage";
import { onScopeDispose, watch } from "reactivity";
import { projectHarnessTrajectory, type HarnessTrajectoryEntry } from "./project.ts";
import type { TrajectorySnapshot } from "./types.ts";

const UPDATE_DELAY_MS = 32;

interface TrajectorySubscriber {
  pending: boolean;
  wake: (() => void) | undefined;
}

export class TrajectoryService {
  private readonly context = inject(Context);
  private readonly tokenUsage = optionalInject(SessionTokenUsageService);
  private readonly subscribers = new Set<TrajectorySubscriber>();
  private notifyTimer: ReturnType<typeof setTimeout> | undefined;
  private disposed = false;

  constructor() {
    watch(
      () =>
        [
          this.context.length,
          this.context.head,
          this.context.pending.length,
          ...this.context.pending,
          this.tokenUsage?.subtreeRecords.value.length ?? 0,
        ] as const,
      () => this.scheduleNotify(),
      { flush: "sync" },
    );
    onScopeDispose(() => this.dispose());
  }

  async load(): Promise<TrajectorySnapshot> {
    const entries: ContextEntry[] = [];
    for await (const entry of this.context.readBackward()) {
      entries.push(entry);
    }
    entries.reverse();
    const all: HarnessTrajectoryEntry[] = [...entries];
    let nextIndex = entries.length > 0 ? entries[entries.length - 1]!.index + 1 : 0;
    for (const message of this.context.pending) {
      all.push({ index: nextIndex++, message });
    }
    return projectHarnessTrajectory(all, this.tokenUsage?.subtreeRecords.value);
  }

  async *subscribe(signal?: AbortSignal): AsyncGenerator<TrajectorySnapshot> {
    const subscriber: TrajectorySubscriber = { pending: false, wake: undefined };
    this.subscribers.add(subscriber);
    const onAbort = (): void => subscriber.wake?.();
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      yield await this.load();
      while (!this.disposed && !signal?.aborted) {
        if (subscriber.pending) {
          subscriber.pending = false;
          yield await this.load();
          continue;
        }
        await new Promise<void>((resolve) => (subscriber.wake = resolve));
        subscriber.wake = undefined;
      }
    } finally {
      signal?.removeEventListener("abort", onAbort);
      this.subscribers.delete(subscriber);
    }
  }

  private scheduleNotify(): void {
    if (this.disposed || this.subscribers.size === 0) return;
    if (this.notifyTimer !== undefined) return;
    this.notifyTimer = setTimeout(() => {
      this.notifyTimer = undefined;
      if (this.disposed) return;
      for (const subscriber of this.subscribers) {
        subscriber.pending = true;
        subscriber.wake?.();
      }
    }, UPDATE_DELAY_MS);
  }

  private dispose(): void {
    this.disposed = true;
    if (this.notifyTimer !== undefined) {
      clearTimeout(this.notifyTimer);
      this.notifyTimer = undefined;
    }
    for (const subscriber of this.subscribers) {
      subscriber.wake?.();
    }
    this.subscribers.clear();
  }
}

export { projectHarnessTrajectory, type HarnessTrajectoryEntry } from "./project.ts";
