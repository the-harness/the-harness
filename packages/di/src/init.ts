import type { EffectScope } from "reactivity";
import type { SetupRecord } from "./setup.ts";

export type InitTask = () => void | Promise<void>;

let activeInitCollector: InitTask[] | undefined;
let activeSetup: SetupRecord | undefined;

export function onServiceInit(fn: InitTask): void {
  if (activeInitCollector === undefined) {
    throw new Error("onServiceInit() must be called inside a DI service constructor or scope setup");
  }
  activeInitCollector.push(fn);
}

export function currentSetup(): SetupRecord | undefined {
  return activeSetup;
}

export function collectingInits<T>(setup: SetupRecord | undefined, fn: () => T): [T, InitTask[]] {
  const prevSetup = activeSetup;
  const prevInit = activeInitCollector;
  const tasks: InitTask[] = [];
  activeSetup = setup;
  activeInitCollector = tasks;
  try {
    return [fn(), tasks];
  } finally {
    activeSetup = prevSetup;
    activeInitCollector = prevInit;
  }
}

export function scheduleInit(
  targetScope: EffectScope,
  tasks: readonly InitTask[],
  deps: ReadonlyArray<Promise<void> | undefined> = [],
): Promise<void> | undefined {
  const depReadies = deps.filter((promise): promise is Promise<void> => promise !== undefined);
  if (tasks.length === 0 && depReadies.length === 0) return undefined;
  const promise = Promise.resolve().then(async () => {
    if (depReadies.length > 0) await Promise.all(depReadies);
    for (const task of tasks) {
      if (!targetScope.active) return;
      await targetScope.run(task);
    }
  });
  promise.catch(() => {});
  return promise;
}
