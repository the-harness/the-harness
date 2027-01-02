import { inspect as utilInspect } from "node:util";
import vm from "node:vm";
import { ImageBlock, TextBlock, type ContentBlock } from "@harness/llm";
import { instrumentPtcCode, instrumentPtcModule } from "./instrument.ts";
import {
  PTC_DEFAULT_TIMEOUT_MS,
  PTC_MAX_TIMEOUT_MS,
  type PtcEvaluateModuleOptions,
  type PtcExecutionContext,
  type PtcLogEntry,
  type PtcNamespace,
} from "./types.ts";

const MAX_STEPS = 50_000_000;
const SYNC_TURN_TIMEOUT_MS = 30_000;
const HARD_WALL_CAP_MS = 2 * 60 * 60 * 1000;

const VM_INIT_SCRIPT = `(() => {
  "use strict";
  const _origToString = Function.prototype.toString;
  Object.defineProperty(Function.prototype, "toString", {
    value: function toString() {
      const src = _origToString.call(this);
      return typeof src === "string" ? src.replace(/__ptcStep\\(\\);/g, "") : src;
    },
    writable: true,
    enumerable: false,
    configurable: true,
  });
  Object.defineProperty(globalThis, "then", {
    value: undefined,
    writable: false,
    enumerable: false,
    configurable: false,
  });
  if ("captureStackTrace" in Error) {
    delete Error.captureStackTrace;
  }
})();`;

export interface RunInPtcVmOptions {
  readonly code: string;
  readonly timeoutMs?: number;
  readonly namespaces: readonly PtcNamespace[];
  readonly abortSignal: AbortSignal;
  readonly releaseSignal?: AbortSignal;
  readonly onLog?: (entry: PtcLogEntry) => void;
}

export interface RunInPtcVmResult {
  readonly logs: readonly PtcLogEntry[];
  readonly wallTimeMs: number;
  readonly error?: string;
  readonly timedOut?: boolean;
  readonly aborted?: boolean;
  readonly released?: boolean;
  readonly completion?: Promise<unknown>;
  readonly cancel?: () => void;
}

export interface PtcVm {
  run(options: Omit<RunInPtcVmOptions, "namespaces">): Promise<RunInPtcVmResult>;
  dispose(): void;
}

function isImageBlockLike(
  value: unknown,
): value is { readonly type: "image"; readonly data: string; readonly mimeType: string } {
  if (typeof value !== "object" || value === null) return false;
  const r = value as Record<string, unknown>;
  return r.type === "image" && typeof r.data === "string" && typeof r.mimeType === "string";
}

function formatInspectValue(value: unknown): string {
  if (typeof value === "string") return value;
  return utilInspect(value, {
    depth: 6,
    maxArrayLength: 100,
    maxStringLength: 10_000,
    breakLength: 100,
  });
}

function formatError(err: unknown): string {
  if (err && typeof err === "object" && "message" in err) {
    const name = "name" in err && err.name ? `${String(err.name)}: ` : "";
    return `${name}${String((err as { message: unknown }).message)}`;
  }
  return String(err);
}

export function createPtcVm(namespaces: readonly PtcNamespace[]): PtcVm {
  const namespaceNames = namespaces.map((ns) => ns.name);
  const sessionAbort = new AbortController();
  let disposed = false;

  const timers = new Map<
    number,
    { kind: "timeout" | "interval"; handle: ReturnType<typeof setTimeout> }
  >();
  let nextTimerId = 1;

  function clearAllTimers(): void {
    for (const entry of timers.values()) {
      if (entry.kind === "timeout") clearTimeout(entry.handle);
      else clearInterval(entry.handle);
    }
    timers.clear();
  }

  let activeRun:
    | {
        readonly logs: PtcLogEntry[];
        readonly onLog?: (entry: PtcLogEntry) => void;
        readonly timeoutMs: number;
        remainingBudgetMs: number;
        budgetTickStartedAt: number;
        activeHostCalls: number;
        timedOut: boolean;
        aborted: boolean;
        released: boolean;
        timeoutMessage: string;
        wallTimer?: ReturnType<typeof setTimeout>;
        onBudgetTimeout?: () => void;
      }
    | undefined;

  let syncTurnDeadline = Date.now() + SYNC_TURN_TIMEOUT_MS;
  let steps = 0;

  const resetSyncTurn = (): void => {
    steps = 0;
    syncTurnDeadline = Date.now() + SYNC_TURN_TIMEOUT_MS;
  };

  const clearBudgetTimer = (): void => {
    if (activeRun?.wallTimer !== undefined) {
      clearTimeout(activeRun.wallTimer);
      activeRun.wallTimer = undefined;
    }
  };

  const armBudgetTimer = (): void => {
    clearBudgetTimer();
    const run = activeRun;
    if (
      disposed ||
      !run ||
      run.timedOut ||
      run.aborted ||
      run.activeHostCalls > 0 ||
      !run.onBudgetTimeout
    ) {
      return;
    }
    if (run.remainingBudgetMs <= 0) {
      run.onBudgetTimeout();
      return;
    }
    run.budgetTickStartedAt = Date.now();
    run.wallTimer = setTimeout(() => {
      if (!activeRun || activeRun !== run) return;
      run.wallTimer = undefined;
      if (disposed || run.timedOut || run.aborted || run.activeHostCalls > 0) return;
      run.remainingBudgetMs = 0;
      run.onBudgetTimeout?.();
    }, run.remainingBudgetMs);
    run.wallTimer.unref?.();
  };

  const enterHostCall = (): void => {
    const run = activeRun;
    if (!run) return;
    if (run.activeHostCalls === 0) {
      run.remainingBudgetMs = Math.max(
        0,
        run.remainingBudgetMs - (Date.now() - run.budgetTickStartedAt),
      );
      clearBudgetTimer();
    }
    run.activeHostCalls++;
  };

  const leaveHostCall = (): void => {
    const run = activeRun;
    if (!run) return;
    if (run.activeHostCalls > 0) run.activeHostCalls--;
    if (run.activeHostCalls === 0) {
      armBudgetTimer();
    }
  };

  const emitLog = (entry: PtcLogEntry): void => {
    if (disposed || !activeRun || activeRun.timedOut || activeRun.aborted || activeRun.released) {
      return;
    }
    activeRun.logs.push(entry);
    activeRun.onLog?.(entry);
  };

  const context = vm.createContext(
    {
      URL,
      URLSearchParams,
      TextEncoder,
      TextDecoder,
      AbortController,
      AbortSignal,
      btoa,
      atob,
      structuredClone,
      crypto,
    },
    { codeGeneration: { strings: false, wasm: false } },
  );
  new vm.Script(VM_INIT_SCRIPT, { filename: "vm_init.js" }).runInContext(context);
  const VmError = vm.runInContext("Error", context) as ErrorConstructor;
  const VmPromise = vm.runInContext("Promise", context) as PromiseConstructor;

  const toVmError = (err: unknown): Error => {
    if (err instanceof Error) {
      const vmErr = new VmError(err.message);
      if (typeof err.name === "string" && err.name.length > 0) {
        vmErr.name = err.name;
      }
      return vmErr;
    }
    return new VmError(String(err));
  };

  const isRunStopped = (runSnapshot: typeof activeRun): boolean =>
    disposed || (runSnapshot !== undefined && (runSnapshot.timedOut || runSnapshot.aborted));

  const wrapHostValue = <T>(value: T, seen = new WeakMap<object, unknown>()): T => {
    if (typeof value === "function") {
      // Leave VM-realm functions (e.g. from PtcSnippets.import) untouched.
      if (!(value instanceof Function)) return value;
      const fn = value as (...args: unknown[]) => unknown;
      return function (this: unknown, ...args: unknown[]) {
        const callerRun = activeRun;
        if (isRunStopped(callerRun)) {
          return new VmPromise(() => {});
        }
        let result: unknown;
        try {
          result = fn.apply(this, args);
        } catch (err) {
          throw toVmError(err);
        }
        if (result && typeof (result as PromiseLike<unknown>).then === "function") {
          const hostPromise = result as PromiseLike<unknown>;
          hostPromise.then(
            () => {},
            () => {},
          );
          if (callerRun && activeRun === callerRun) {
            enterHostCall();
          }
          return new VmPromise((resolve, reject) => {
            hostPromise.then(
              (resolved) => {
                if (callerRun && activeRun === callerRun) {
                  leaveHostCall();
                }
                if (isRunStopped(callerRun)) return;
                resetSyncTurn();
                resolve(wrapHostValue(resolved, seen));
              },
              (err) => {
                if (callerRun && activeRun === callerRun) {
                  leaveHostCall();
                }
                if (isRunStopped(callerRun)) return;
                resetSyncTurn();
                reject(toVmError(err));
              },
            );
          }) as unknown;
        }
        return wrapHostValue(result, seen);
      } as unknown as T;
    }
    if (!value || typeof value !== "object") return value;
    if (
      value instanceof Error ||
      value instanceof Uint8Array ||
      value instanceof Date ||
      value instanceof RegExp ||
      isImageBlockLike(value)
    ) {
      return value;
    }
    if (seen.has(value)) return seen.get(value) as T;
    if (Array.isArray(value)) {
      if (!(value instanceof Array)) return value;
      const arr = value.map((item) => wrapHostValue(item, seen));
      seen.set(value, arr);
      return arr as unknown as T;
    }
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) return value;
    const out: Record<string, unknown> = {};
    seen.set(value, out);
    for (const key of Object.keys(value)) {
      out[key] = wrapHostValue((value as Record<string, unknown>)[key], seen);
    }
    return out as T;
  };

  const installGlobal = (name: string, value: unknown): void => {
    Object.defineProperty(context, name, {
      value,
      writable: false,
      enumerable: true,
      configurable: false,
    });
  };

  installGlobal("__ptcStep", () => {
    if (disposed) {
      throw new VmError("Execution disposed");
    }
    if (activeRun && (activeRun.timedOut || activeRun.aborted)) {
      throw new VmError("Execution invalidated");
    }
    if (Date.now() >= syncTurnDeadline) {
      const msg = `Execution sync turn timed out after ${SYNC_TURN_TIMEOUT_MS}ms`;
      if (activeRun) {
        activeRun.timedOut = true;
        activeRun.timeoutMessage = msg;
      }
      throw new VmError(msg);
    }
    if (++steps > MAX_STEPS) {
      throw new RangeError("Execution step limit exceeded");
    }
  });

  installGlobal("inspect", (...args: unknown[]) => {
    if (disposed || !activeRun || activeRun.timedOut || activeRun.aborted || activeRun.released) {
      return;
    }
    const emitted: ContentBlock[] = [];
    const textParts: string[] = [];
    const flushText = () => {
      if (textParts.length === 0) return;
      emitted.push(TextBlock.create({ text: textParts.join(" ") }));
      textParts.length = 0;
    };
    for (const arg of args) {
      if (arg instanceof ImageBlock && typeof arg.data === "string") {
        flushText();
        emitted.push(ImageBlock.create({ data: arg.data, mimeType: arg.mimeType }));
      } else if (isImageBlockLike(arg)) {
        flushText();
        emitted.push(ImageBlock.create({ data: arg.data, mimeType: arg.mimeType }));
      } else {
        textParts.push(formatInspectValue(arg));
      }
    }
    flushText();
    if (emitted.length > 0) {
      emitLog({ type: "inspect", op: "inspect", blocks: emitted });
    }
  });

  installGlobal("setTimeout", (cb: unknown, delayMs?: unknown, ...args: unknown[]) => {
    if (disposed || typeof cb !== "function") return 0;
    const id = nextTimerId++;
    const ms = typeof delayMs === "number" && Number.isFinite(delayMs) ? Math.max(0, delayMs) : 0;
    const handle = setTimeout(() => {
      timers.delete(id);
      if (disposed) return;
      resetSyncTurn();
      try {
        (cb as (...a: unknown[]) => unknown)(...args);
      } catch {
        // Timer callback errors do not crash the host.
      }
    }, ms);
    handle.unref?.();
    timers.set(id, { kind: "timeout", handle });
    return id;
  });

  installGlobal("setInterval", (cb: unknown, delayMs?: unknown, ...args: unknown[]) => {
    if (disposed || typeof cb !== "function") return 0;
    const id = nextTimerId++;
    const ms = typeof delayMs === "number" && Number.isFinite(delayMs) ? Math.max(1, delayMs) : 1;
    const handle = setInterval(() => {
      if (disposed) {
        clearInterval(handle);
        timers.delete(id);
        return;
      }
      resetSyncTurn();
      try {
        (cb as (...a: unknown[]) => unknown)(...args);
      } catch {
        // Timer callback errors do not crash the host.
      }
    }, ms);
    handle.unref?.();
    timers.set(id, { kind: "interval", handle });
    return id;
  });

  installGlobal("clearTimeout", (id: unknown) => {
    if (typeof id !== "number") return;
    const entry = timers.get(id);
    if (!entry) return;
    if (entry.kind === "timeout") clearTimeout(entry.handle);
    else clearInterval(entry.handle);
    timers.delete(id);
  });

  installGlobal("clearInterval", (id: unknown) => {
    if (typeof id !== "number") return;
    const entry = timers.get(id);
    if (!entry) return;
    if (entry.kind === "timeout") clearTimeout(entry.handle);
    else clearInterval(entry.handle);
    timers.delete(id);
  });

  const evaluateModule = async (
    modOptions: PtcEvaluateModuleOptions,
  ): Promise<Record<string, unknown>> => {
    if (disposed) {
      throw new Error("Execution disposed");
    }
    const wrappedModule = instrumentPtcModule(modOptions.source, namespaceNames);
    const modScript = new vm.Script(wrappedModule, { filename: modOptions.filename });
    resetSyncTurn();
    const fn = modScript.runInContext(context, {
      timeout: SYNC_TURN_TIMEOUT_MS + 50,
      breakOnSigint: true,
    }) as (exports: Record<string, unknown>) => Promise<Record<string, unknown>>;
    const exportsObj: Record<string, unknown> = {};
    await fn(exportsObj);
    return exportsObj;
  };

  for (const ns of namespaces) {
    const nsCtx: PtcExecutionContext = {
      signal: sessionAbort.signal,
      log: (entry) => {
        emitLog({
          type: entry.type,
          op: `${ns.name}.${entry.op}`,
          blocks: entry.blocks,
        });
      },
      evaluateModule,
    };
    installGlobal(ns.name, wrapHostValue(ns.create(nsCtx)));
  }

  const protectedKeys = new Set<string | symbol>(Reflect.ownKeys(context));

  const clearUserGlobals = (): void => {
    for (const key of Reflect.ownKeys(context)) {
      if (!protectedKeys.has(key)) {
        Reflect.deleteProperty(context, key);
      }
    }
  };

  return {
    async run(options) {
      const startedAt = Date.now();
      if (disposed || options.abortSignal.aborted) {
        return {
          logs: [],
          wallTimeMs: 0,
          error: "Execution aborted",
          aborted: true,
        };
      }

      clearUserGlobals();

      const timeoutMs = Math.min(
        Math.max(1, options.timeoutMs ?? PTC_DEFAULT_TIMEOUT_MS),
        PTC_MAX_TIMEOUT_MS,
      );
      const wrappedCode = instrumentPtcCode(options.code, namespaceNames);
      const runState: NonNullable<typeof activeRun> = {
        logs: [],
        onLog: options.onLog,
        timeoutMs,
        remainingBudgetMs: timeoutMs,
        budgetTickStartedAt: startedAt,
        activeHostCalls: 0,
        timedOut: false,
        aborted: false,
        released: false,
        timeoutMessage: `Execution timed out after ${timeoutMs}ms`,
      };
      activeRun = runState;

      let hardCapTimer: ReturnType<typeof setTimeout> | undefined;
      let onAbortRace: (() => void) | undefined;
      let onReleaseRace: (() => void) | undefined;
      let onSessionDispose: (() => void) | undefined;
      const onParentAbort = () => {
        runState.aborted = true;
        clearBudgetTimer();
      };
      options.abortSignal.addEventListener("abort", onParentAbort, { once: true });

      try {
        resetSyncTurn();
        const script = new vm.Script(wrappedCode, { filename: "run_code.js" });
        const promise = script.runInContext(context, {
          timeout: SYNC_TURN_TIMEOUT_MS + 50,
          breakOnSigint: true,
        }) as Promise<unknown>;

        if (runState.timedOut) {
          if (promise && typeof (promise as PromiseLike<unknown>).then === "function") {
            (promise as PromiseLike<unknown>).then(
              () => {},
              () => {},
            );
          }
          return {
            logs: runState.logs,
            wallTimeMs: Date.now() - startedAt,
            error: runState.timeoutMessage,
            timedOut: true,
          };
        }

        const raceResult = await new Promise<
          | { status: "done" }
          | { status: "timeout" }
          | { status: "aborted" }
          | { status: "released" }
          | { status: "error"; error: string }
        >((resolve) => {
          runState.onBudgetTimeout = () => {
            runState.timedOut = true;
            runState.timeoutMessage = `Execution timed out after ${timeoutMs}ms`;
            clearBudgetTimer();
            resolve({ status: "timeout" });
          };
          armBudgetTimer();

          const hardCapMs = Math.max(timeoutMs, HARD_WALL_CAP_MS);
          hardCapTimer = setTimeout(() => {
            hardCapTimer = undefined;
            if (disposed || runState.timedOut || runState.aborted) return;
            runState.timedOut = true;
            runState.timeoutMessage = `Execution exceeded hard wall-clock cap of ${hardCapMs}ms`;
            clearBudgetTimer();
            resolve({ status: "timeout" });
          }, hardCapMs);
          hardCapTimer.unref?.();

          onAbortRace = () => {
            runState.aborted = true;
            clearBudgetTimer();
            resolve({ status: "aborted" });
          };
          if (options.abortSignal.aborted) {
            onAbortRace();
            return;
          }
          options.abortSignal.addEventListener("abort", onAbortRace, { once: true });

          onSessionDispose = () => {
            runState.aborted = true;
            clearBudgetTimer();
            resolve({ status: "aborted" });
          };
          sessionAbort.signal.addEventListener("abort", onSessionDispose, { once: true });

          if (options.releaseSignal) {
            onReleaseRace = () => {
              if (runState.timedOut || runState.aborted || runState.released || disposed) return;
              runState.released = true;
              clearBudgetTimer();
              resolve({ status: "released" });
            };
            if (options.releaseSignal.aborted) {
              onReleaseRace();
              return;
            }
            options.releaseSignal.addEventListener("abort", onReleaseRace, { once: true });
          }

          const onSuccess = () => resolve({ status: "done" });
          const onError = (err: unknown) => {
            if (runState.timedOut || runState.aborted || disposed) return;
            resolve({ status: "error", error: formatError(err) });
          };
          if (promise && typeof (promise as PromiseLike<unknown>).then === "function") {
            (promise as PromiseLike<unknown>).then(onSuccess, onError);
          } else {
            Promise.resolve(promise).then(onSuccess, onError);
          }
        });

        const wallTimeMs = Date.now() - startedAt;
        if (raceResult.status === "timeout") {
          return {
            logs: runState.logs,
            wallTimeMs,
            error: runState.timeoutMessage,
            timedOut: true,
          };
        }
        if (raceResult.status === "aborted") {
          return {
            logs: runState.logs,
            wallTimeMs,
            error: "Execution aborted",
            aborted: true,
          };
        }
        if (raceResult.status === "released") {
          return {
            logs: runState.logs,
            wallTimeMs,
            released: true,
            completion: Promise.resolve(promise),
            cancel: () => {
              runState.aborted = true;
            },
          };
        }
        if (raceResult.status === "error") {
          return {
            logs: runState.logs,
            wallTimeMs,
            error: raceResult.error,
          };
        }
        return { logs: runState.logs, wallTimeMs };
      } catch (err) {
        const wallTimeMs = Date.now() - startedAt;
        return {
          logs: runState.logs,
          wallTimeMs,
          error: formatError(err),
        };
      } finally {
        clearBudgetTimer();
        if (hardCapTimer !== undefined) {
          clearTimeout(hardCapTimer);
        }
        options.abortSignal.removeEventListener("abort", onParentAbort);
        if (onAbortRace) {
          options.abortSignal.removeEventListener("abort", onAbortRace);
        }
        if (onReleaseRace && options.releaseSignal) {
          options.releaseSignal.removeEventListener("abort", onReleaseRace);
        }
        if (onSessionDispose) {
          sessionAbort.signal.removeEventListener("abort", onSessionDispose);
        }
        if (activeRun === runState) {
          activeRun = undefined;
        }
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      clearBudgetTimer();
      clearAllTimers();
      sessionAbort.abort(new Error("PTC VM session disposed"));
    },
  };
}

export async function runInPtcVm(options: RunInPtcVmOptions): Promise<RunInPtcVmResult> {
  const vmInstance = createPtcVm(options.namespaces);
  try {
    return await vmInstance.run(options);
  } finally {
    vmInstance.dispose();
  }
}
