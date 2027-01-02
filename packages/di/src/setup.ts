import { effectScope, type EffectScope, type WatchHandle } from "reactivity";
import type { Descriptor, ServiceIdentifier } from "./descriptors.ts";
import { collectingInits, currentSetup, scheduleInit, type InitTask } from "./init.ts";
import { runInInjectionContext, type ServiceEntries } from "./instantiation.ts";
import type { Scope } from "./scope.ts";
import { stopUntracked, untracked } from "./tracking.ts";
import { attemptRecovery } from "./transaction.ts";
import {
  markSetupWatcherRunning,
  trackSetupWatcher,
  unmarkSetupWatcherRunning,
  watchSync,
} from "./updates.ts";

// What a setup provided into its host scope; nested setups share their parent's host.
type Owned = Set<ServiceIdentifier<unknown>>;

type SetupOverride = (original: (...args: any[]) => void, ...args: any[]) => void;

const setupUnits = new WeakSet<Function>();

export interface SetupRecord {
  readonly host: Scope;
  readonly parent: SetupRecord | undefined;
  // Position of this setup in the setup tree, and how many slots its current run has claimed.
  readonly path: readonly number[];
  nextSlot: number;
  watcher: WatchHandle;
  scope?: EffectScope;
  ready?: Promise<void>;
  owned: Owned;
  // What the latest run provides; settled into `owned` once that run succeeds.
  collecting: Owned;
  // Nested setups created by the current run.
  children: SetupRecord[];
  // Ids provided by this setup's current run or a nested setup it started; an outer setup passes
  // its map down, so the first provide of an id anywhere in that tree wins.
  claimed: Map<ServiceIdentifier<unknown>, Descriptor<unknown>>;
  // What the ancestors had claimed when this setup was started; a re-run on its own starts here.
  readonly inherited: ReadonlyMap<ServiceIdentifier<unknown>, Descriptor<unknown>>;
  overrides?: Map<Function, SetupOverride[]>;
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

let nextRootSlot = 0;

/**
 * Position of the current registration in the setup tree: the setup's own path plus the number of
 * registrations made in its current run. A re-run setup claims the same positions again, so ordered
 * registries stay in orchestrator order without the registering code tracking anything.
 */
export function setupSlot(): readonly number[] | undefined {
  const setup = currentSetup();
  if (setup === undefined) return undefined;
  return [...setup.path, setup.nextSlot++];
}

function compareSlots(a: readonly number[], b: readonly number[]): number {
  const length = Math.min(a.length, b.length);
  for (let index = 0; index < length; index++) {
    if (a[index] !== b[index]) return a[index]! - b[index]!;
  }
  return a.length - b.length;
}

export function compareSetupSlots(a: readonly number[] | undefined, b: readonly number[] | undefined): number {
  if (a === undefined) return b === undefined ? 0 : 1;
  if (b === undefined) return -1;
  return compareSlots(a, b);
}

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

function collectOverrides(record: SetupRecord | undefined, target: Function): SetupOverride[] {
  const ancestors: SetupRecord[] = [];
  for (let cur = record; cur !== undefined; cur = cur.parent) {
    if (cur.overrides?.has(target)) ancestors.push(cur);
  }
  const chain: SetupOverride[] = [];
  for (let i = ancestors.length - 1; i >= 0; i--) {
    chain.push(...ancestors[i]!.overrides!.get(target)!);
  }
  return chain;
}

function invokeOverrideChain<Args extends unknown[]>(
  chain: readonly SetupOverride[],
  base: (...args: Args) => void,
  args: Args,
): void {
  const dispatch = (index: number, currentArgs: Args): void => {
    const handler = chain[index];
    if (handler === undefined) {
      base(...currentArgs);
      return;
    }
    handler((...nextArgs: Args) => dispatch(index + 1, nextArgs), ...currentArgs);
  };
  dispatch(0, args);
}

export function defineSetup<Args extends unknown[]>(
  fn: (...args: Args) => void,
): (...args: Args) => void {
  const unit = (...args: Args): void => {
    const parent = runningSetup(`${fn.name || "A setup unit"}()`);
    const chain = collectOverrides(parent, unit);
    createSetup(
      parent.host,
      chain.length === 0 ? () => fn(...args) : () => invokeOverrideChain(chain, fn, args),
      parent,
    );
  };
  setupUnits.add(unit);
  return unit;
}

export function useSetupOverride<Args extends unknown[]>(
  target: (...args: Args) => void,
  override: (original: (...args: Args) => void, ...args: Args) => void,
): void {
  const setup = runningSetup("useSetupOverride()");
  if (!setupUnits.has(target)) {
    throw new Error("useSetupOverride() target must be created with defineSetup()");
  }
  setup.overrides ??= new Map();
  let list = setup.overrides.get(target);
  if (list === undefined) {
    list = [];
    setup.overrides.set(target, list);
  }
  list.push(override as SetupOverride);
}

export function useServices(entries: ServiceEntries): void {
  runningSetup("useServices()").host.provideAll(entries);
}

export function createSetup(host: Scope, fn: () => void, parent: SetupRecord | undefined): SetupRecord {
  const container = parent?.scope ?? host._effectScope;
  if (parent !== undefined && !container.active) {
    throw new Error(
      "A setup was rerun while its nested setup was running; a setup must not depend on a service that its own nested setup provides",
    );
  }
  const record: SetupRecord = {
    host,
    parent,
    path: parent === undefined ? [nextRootSlot++] : [...parent.path, parent.nextSlot++],
    nextSlot: 0,
    watcher: undefined!,
    owned: new Set(),
    collecting: new Set(),
    children: [],
    claimed: new Map(),
    inherited: new Map(parent?.claimed),
  };
  // Registered before the first run so a failing first run still hands its services over.
  parent?.children.push(record);
  // Cleanups of the previous run are not dependencies of the next one.
  const stopRun = (): void => {
    const scope = record.scope;
    record.scope = undefined;
    record.ready = undefined;
    stopUntracked(scope);
  };
  const [watcher, firstError] = watchSync(container, () => {
    const currentWatcher = record.watcher;
    if (currentWatcher !== undefined) markSetupWatcherRunning(currentWatcher);
    try {
      record.nextSlot = 0;
      record.overrides = undefined;
      const stale = takeDescendants(record);
      stopRun();
      if (!container.active) return;
      const setupScope = container.run(() => effectScope())!;
      record.scope = setupScope;
      const collecting: Owned = new Set();
      record.collecting = collecting;
      record.claimed = new Map(record.inherited);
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
    } finally {
      if (currentWatcher !== undefined) unmarkSetupWatcherRunning(currentWatcher);
    }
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
