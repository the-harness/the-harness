import { effectScope, type EffectScope, type WatchHandle } from "reactivity";
import type { ServiceIdentifier } from "./descriptors.ts";
import { collectingInits, currentSetup, scheduleInit, type InitTask } from "./init.ts";
import { runInInjectionContext, type ServiceEntries } from "./instantiation.ts";
import type { Scope } from "./scope.ts";
import { stopUntracked, untracked } from "./tracking.ts";
import { attemptRecovery } from "./transaction.ts";
import { trackSetupWatcher, watchSync } from "./updates.ts";

// What a setup provided into its host scope; nested setups share their parent's host.
type Owned = Set<ServiceIdentifier<unknown>>;

export interface SetupRecord {
  readonly host: Scope;
  watcher: WatchHandle;
  scope?: EffectScope;
  ready?: Promise<void>;
  owned: Owned;
  // What the latest run provides; settled into `owned` once that run succeeds.
  collecting: Owned;
  // Nested setups created by the current run.
  children: SetupRecord[];
}

let setupErrorSink: ((error: unknown) => void) | undefined;

function reportSetupError(error: unknown): void {
  if (setupErrorSink === undefined) throw error;
  setupErrorSink(error);
}

// Errors of setup re-runs inside `fn` go to `sink` instead of being thrown.
export function withSetupErrorSink(sink: (error: unknown) => void, fn: () => void): void {
  const prevSink = setupErrorSink;
  setupErrorSink = sink;
  try {
    fn();
  } finally {
    setupErrorSink = prevSink;
  }
}

// Thrown by a setup that injects a service whose initialization has not settled; the setup re-runs once it has.
export const SETUP_NOT_READY = Symbol("setup-not-ready");

function takeDescendants(record: SetupRecord): SetupRecord[] {
  const all: SetupRecord[] = [];
  const visit = (parent: SetupRecord): void => {
    for (const child of parent.children) {
      all.push(child);
      visit(child);
    }
    parent.children = [];
  };
  visit(record);
  return all;
}

// A setup stopped by its enclosing re-run keeps nothing the new run provided again.
interface Release {
  readonly id: ServiceIdentifier<unknown>;
  readonly owner: SetupRecord;
}

function ownedReleases(owner: SetupRecord, owned: Owned, keep?: Owned): Release[] {
  return [...owned].reverse().flatMap((id) => (keep?.has(id) ? [] : [{ id, owner }]));
}

// A service another one still depends on can only go after it, whichever setup owns either, so
// releases retry until nothing moves. What cannot be released stays owned by `heir`.
function releaseAll(releases: readonly Release[], heir: SetupRecord, errors: unknown[]): void {
  let queue = heir.host.isDisposed ? [] : releases;
  for (;;) {
    const failed: Array<readonly [Release, unknown]> = [];
    for (const release of queue) {
      try {
        heir.host.releaseOwned(release.id, release.owner);
      } catch (error) {
        failed.push([release, error]);
      }
    }
    if (failed.length === 0 || failed.length === queue.length) {
      for (const [{ id, owner }, error] of failed) {
        errors.push(error);
        adopt(heir, owner, id);
      }
      return;
    }
    queue = failed.map(([release]) => release);
  }
}

function adopt(record: SetupRecord, from: SetupRecord, id: ServiceIdentifier<unknown>): void {
  record.host.transferOwned(id, from, record);
  record.owned.add(id);
}

function runningSetup(caller: string): SetupRecord {
  const setup = currentSetup();
  if (setup === undefined) {
    throw new Error(`${caller} can only be called inside a setup`);
  }
  return setup;
}

export function useSetup(fn: () => void): void {
  const parent = runningSetup("useSetup()");
  createSetup(parent.host, fn, parent);
}

export function defineSetup<Args extends unknown[]>(
  fn: (...args: Args) => void,
): (...args: Args) => void {
  return (...args) => {
    const parent = runningSetup(`${fn.name || "A setup unit"}()`);
    createSetup(parent.host, () => fn(...args), parent);
  };
}

export function useServices(entries: ServiceEntries): void {
  runningSetup("useServices()").host.provideAll(entries);
}

export function createSetup(host: Scope, fn: () => void, parent: SetupRecord | undefined): SetupRecord {
  const record: SetupRecord = {
    host,
    watcher: undefined!,
    owned: new Set(),
    collecting: new Set(),
    children: [],
  };
  // Registered before the first run so a failing first run still hands its services over.
  parent?.children.push(record);
  const container = parent?.scope ?? host._effectScope;
  // Cleanups of the previous run are not dependencies of the next one.
  const stopRun = (): void => {
    const scope = record.scope;
    record.scope = undefined;
    stopUntracked(scope);
  };
  const [watcher, firstError] = watchSync(container, () => {
    const stale = takeDescendants(record);
    stopRun();
    if (!container.active) return;
    const setupScope = container.run(() => effectScope())!;
    record.scope = setupScope;
    const collecting: Owned = new Set();
    record.collecting = collecting;
    const context = host._instantiationContext(host._createInstantiation(setupScope), "setup");
    let initTasks: InitTask[];
    try {
      [, initTasks] = collectingInits(record, () =>
        setupScope.run(() => runInInjectionContext(context, () => untracked(fn, true))),
      );
    } catch (error) {
      for (const id of collecting) record.owned.add(id);
      for (const child of [...stale, ...takeDescendants(record)]) {
        for (const id of child.owned) adopt(record, child, id);
      }
      if (record.scope === setupScope) attemptRecovery(stopRun);
      if (error === SETUP_NOT_READY) return;
      if (record.watcher === undefined) throw error;
      reportSetupError(error);
      return;
    }
    record.ready = scheduleInit(setupScope, initTasks);
    const prevOwned = record.owned;
    record.owned = collecting;
    // The run itself succeeded and stays in place; only report what could not be released.
    const releaseErrors: unknown[] = [];
    releaseAll(
      [
        ...ownedReleases(record, prevOwned, collecting),
        ...stale.flatMap((child) => ownedReleases(child, child.owned)),
      ],
      record,
      releaseErrors,
    );
    for (const error of releaseErrors) reportSetupError(error);
  });
  record.watcher = watcher;
  trackSetupWatcher(watcher);
  if (firstError !== undefined) {
    record.watcher.stop();
    if (parent !== undefined) parent.children.splice(parent.children.indexOf(record), 1);
    // What cannot be released stays provided; the run's own error is the one to report.
    releaseAll(ownedReleases(record, record.owned), record, []);
    throw firstError.error;
  }
  return record;
}
