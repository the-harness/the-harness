import { canonicalClass, latestClass, registerClassVersion } from "@harness/hot";
import { watchSyncEffect, type EffectScope, type WatchHandle } from "reactivity";
import { Descriptor, type ServiceConstructor, type ServiceIdentifier } from "./descriptors.ts";
import type { Scope } from "./scope.ts";
import { withSetupErrorSink } from "./setup.ts";
import { beginTransaction, collectErrors, commitTransaction, rollbackTransaction } from "./transaction.ts";

export const liveRoots = new Set<Scope>();
let batchDepth = 0;
const setupHandles = new WeakSet<WatchHandle>();
const runningSetupWatchers = new Set<WatchHandle>();

export function trackSetupWatcher(watcher: WatchHandle): void {
  setupHandles.add(watcher);
}

export function markSetupWatcherRunning(watcher: WatchHandle): void {
  runningSetupWatchers.add(watcher);
}

export function unmarkSetupWatcherRunning(watcher: WatchHandle): void {
  runningSetupWatchers.delete(watcher);
}
// Setups a batch paused stay paused until the batch itself resumes them, so one it resumed earlier
// cannot run them midway through its own run by providing services.
const batchPaused = new Set<WatchHandle>();

// Runs `effect` in a sync watcher of `scope`. An error of its first run, which would leave no
// handle to stop the watcher with, is returned with the handle instead of thrown.
export function watchSync(
  scope: EffectScope,
  effect: () => void,
): [WatchHandle, { readonly error: unknown } | undefined] {
  let handle: WatchHandle | undefined;
  let firstError: { readonly error: unknown } | undefined;
  handle = scope.run(() =>
    watchSyncEffect(() => {
      try {
        effect();
      } catch (error) {
        if (handle !== undefined) throw error;
        firstError = { error };
      }
    }),
  )!;
  return [handle, firstError];
}

// Pauses the service and setup watchers under `scopes` that no enclosing batch already paused.
export function pauseWatchers(scopes: Iterable<Scope>, except?: WatchHandle): WatchHandle[] {
  if (batchDepth > 0) return [];
  const watchers = [...scopes]
    .flatMap((scope) => scope._collectWatchers())
    .filter(
      (watcher) =>
        watcher !== except &&
        !batchPaused.has(watcher) &&
        !runningSetupWatchers.has(watcher),
    );
  for (const watcher of watchers) watcher.pause();
  return watchers;
}

/**
 * @internal Runs `fn` with every service and setup watcher of every live scope paused, so the
 * changes it makes are observed together once it returns. Returns the errors thrown by `fn` and by
 * the re-computation it caused instead of throwing them.
 */
export function batchScopeUpdates(fn: () => void): unknown[] {
  const errors: unknown[] = [];
  const watchers = pauseWatchers(liveRoots);
  for (const watcher of watchers) if (setupHandles.has(watcher)) batchPaused.add(watcher);
  withSetupErrorSink(
    (error) => errors.push(error),
    () => {
      batchDepth++;
      try {
        fn();
      } catch (error) {
        errors.push(error);
      } finally {
        batchDepth--;
        const resumeErrors = collectErrors(watchers, (watcher) => {
          batchPaused.delete(watcher);
          watcher.resume();
        });
        errors.push(...resumeErrors);
      }
    },
  );
  return errors;
}

export type ScopeUpdateResult =
  | { readonly applied: true; readonly releaseErrors: unknown[] }
  | { readonly applied: false; readonly errors: unknown[]; readonly revertErrors: unknown[] };

/**
 * @internal Applies `apply` across every live scope as one batched transaction. Rebuilt services
 * keep their previous instances until it succeeded; if it or the recomputation it caused failed,
 * the scope changes are undone and `revert` runs in the same batch.
 */
export function updateScopes(apply: () => void, revert: () => void): ScopeUpdateResult {
  beginTransaction();
  const errors = batchScopeUpdates(apply);
  if (errors.length === 0) return { applied: true, releaseErrors: commitTransaction() };
  const revertErrors = batchScopeUpdates(() => {
    errors.push(...rollbackTransaction());
    revert();
  });
  return { applied: false, errors, revertErrors };
}

export function replaceService<T>(
  prevCtor: ServiceConstructor<T>,
  nextCtor: ServiceConstructor<T>,
): number {
  const prevLatest = latestClass(prevCtor);
  registerClassVersion(prevCtor, nextCtor);
  const family = canonicalClass(prevCtor);
  // Reaches every registration made with any version of the class.
  const targets = [...liveRoots].flatMap((root) => root._registrations(family));
  const done: Array<readonly [Scope, ServiceIdentifier<unknown>, Descriptor<unknown>]> = [];
  try {
    for (const [scope, id, prev] of targets) {
      if (scope.isDisposed || prev.ctor === nextCtor) continue;
      scope._replace(id, new Descriptor(nextCtor, prev.staticArguments));
      done.push([scope, id, prev]);
    }
  } catch (error) {
    // The failed scope restored itself; put back the others and the version constructed.
    registerClassVersion(nextCtor, prevLatest);
    for (const [scope, id, prev] of done.reverse()) {
      if (!scope.isDisposed) scope._replace(id, prev);
    }
    throw error;
  }
  return done.length;
}
