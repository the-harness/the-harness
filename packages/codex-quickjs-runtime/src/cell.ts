import { randomUUID } from "node:crypto";
import RELEASE_SYNC from "@jitl/quickjs-singlefile-browser-release-sync";
import {
  newQuickJSWASMModuleFromVariant,
  type QuickJSContext,
  type QuickJSHandle,
  type QuickJSRuntime,
  type QuickJSWASMModule,
} from "quickjs-emscripten-core";
import {
  formatError,
  formatTextValue,
  parseContentBlock,
  parseMediaInput,
  toQuickJsValue,
} from "./codec.ts";
import { CODEX_QUICKJS_HELPERS_JS } from "./helpers.ts";
import type {
  CodexQuickJsCellResult,
  CodexQuickJsCellStatus,
  CodexQuickJsExecuteOptions,
  CodexQuickJsOutputItem,
} from "./types.ts";

const DEFAULT_MEMORY_LIMIT_BYTES = 64 * 1024 * 1024;
const DEFAULT_MAX_STACK_SIZE_BYTES = 1024 * 1024;

let quickJsPromise: Promise<QuickJSWASMModule> | undefined;

export class CodexQuickJsCell {
  readonly cellId: string = randomUUID();

  private readonly options: CodexQuickJsExecuteOptions;
  private readonly sessionStore: Map<string, unknown>;
  private readonly pendingWrites = new Map<string, unknown>();
  private readonly outputs: CodexQuickJsOutputItem[] = [];
  private readonly abortController = new AbortController();
  private readonly timers = new Map<
    number,
    { timer: ReturnType<typeof setTimeout>; fn: QuickJSHandle }
  >();
  private readonly pendingDeferreds = new Set<{ dispose(): void }>();
  private nextTimerId = 1;
  private pendingHostCalls = 0;

  private runtime: QuickJSRuntime | undefined;
  private context: QuickJSContext | undefined;
  private interrupted = false;
  private status: CodexQuickJsCellStatus = "running";
  private error: string | undefined;
  private cursor = 0;

  private yieldWake: (() => void) | undefined;
  private yieldRequested = false;
  private doneWake: (() => void) | undefined;
  private readonly donePromise: Promise<void>;
  private resolveDone!: () => void;

  constructor(options: CodexQuickJsExecuteOptions, sessionStore: Map<string, unknown>) {
    this.options = options;
    this.sessionStore = sessionStore;
    this.donePromise = new Promise<void>((resolve) => {
      this.resolveDone = resolve;
    });
  }

  get isFinished(): boolean {
    return this.status !== "running";
  }

  async start(yieldTimeMs?: number): Promise<CodexQuickJsCellResult> {
    if (this.options.signal?.aborted) return this.terminate("Aborted");
    const onAbort = () => this.terminate("Aborted");
    this.options.signal?.addEventListener("abort", onAbort, { once: true });

    const timeoutTimer =
      this.options.timeoutMs !== undefined && this.options.timeoutMs > 0
        ? setTimeout(() => this.finish("failed", "Execution timed out"), this.options.timeoutMs)
        : undefined;

    try {
      const module = await (quickJsPromise ??= newQuickJSWASMModuleFromVariant(RELEASE_SYNC));
      if (this.isFinished) return this.snapshotResult();

      const runtime = module.newRuntime();
      this.runtime = runtime;
      runtime.setMemoryLimit(this.options.memoryLimitBytes ?? DEFAULT_MEMORY_LIMIT_BYTES);
      runtime.setMaxStackSize(this.options.maxStackSizeBytes ?? DEFAULT_MAX_STACK_SIZE_BYTES);
      runtime.removeModuleLoader();
      runtime.setInterruptHandler(() => this.interrupted);

      const context = runtime.newContext();
      this.context = context;
      this.installGlobals(context);

      const helpersResult = context.evalCode(CODEX_QUICKJS_HELPERS_JS, "code_mode_helpers.js");
      if (helpersResult.error) {
        const err = context.dump(helpersResult.error);
        helpersResult.error.dispose();
        this.finish("failed", `Failed to initialize helpers: ${formatError(err)}`);
        return this.snapshotResult();
      }
      helpersResult.value.dispose();

      const evalResult = context.evalCode(this.options.code, "exec_main.mjs", { type: "module" });
      if (evalResult.error) {
        const err = context.dump(evalResult.error);
        evalResult.error.dispose();
        this.finish("failed", formatError(err));
        return this.snapshotResult();
      }

      this.watchMainPromise(context, evalResult.value);
      evalResult.value.dispose();
      this.pumpJobs();
    } catch (err) {
      if (!this.isFinished) this.finish("failed", formatError(err));
    } finally {
      const clearTimers = () => {
        if (timeoutTimer !== undefined) clearTimeout(timeoutTimer);
        this.options.signal?.removeEventListener("abort", onAbort);
      };
      if (this.isFinished) clearTimers();
      else void this.donePromise.finally(clearTimers);
    }

    const observeSignal =
      this.options.signal && this.options.observeSignal
        ? AbortSignal.any([this.options.signal, this.options.observeSignal])
        : (this.options.observeSignal ?? this.options.signal);
    return this.observe(yieldTimeMs, observeSignal);
  }

  async observe(yieldTimeMs?: number, signal?: AbortSignal): Promise<CodexQuickJsCellResult> {
    if (this.isFinished || signal?.aborted || this.yieldRequested) {
      this.yieldRequested = false;
      return this.snapshotResult();
    }

    await new Promise<void>((resolve) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const finish = () => {
        if (settled) return;
        settled = true;
        if (timer !== undefined) clearTimeout(timer);
        signal?.removeEventListener("abort", finish);
        if (this.yieldWake === finish) this.yieldWake = undefined;
        if (this.doneWake === finish) this.doneWake = undefined;
        resolve();
      };
      this.yieldWake = finish;
      this.doneWake = finish;
      signal?.addEventListener("abort", finish, { once: true });
      if (yieldTimeMs !== undefined && yieldTimeMs >= 0) {
        timer = setTimeout(finish, yieldTimeMs);
      }
    });

    return this.snapshotResult();
  }

  terminate(reason = "Terminated"): CodexQuickJsCellResult {
    this.finish("terminated", reason);
    return this.snapshotResult();
  }

  private finish(status: Exclude<CodexQuickJsCellStatus, "running">, error?: string): void {
    if (this.isFinished) return;
    if (status === "completed" || status === "failed") {
      for (const [key, value] of this.pendingWrites) this.sessionStore.set(key, value);
    }
    if (status !== "completed" || this.pendingHostCalls > 0) {
      this.abortController.abort(error);
    }
    this.interrupted = true;
    this.status = status;
    this.error = error;
    this.doneWake?.();
    this.resolveDone();
    queueMicrotask(() => this.cleanup());
  }

  private cleanup(): void {
    for (const entry of this.timers.values()) {
      clearTimeout(entry.timer);
      entry.fn.dispose();
    }
    this.timers.clear();
    for (const deferred of this.pendingDeferreds) deferred.dispose();
    this.pendingDeferreds.clear();
    this.context?.dispose();
    this.context = undefined;
    this.runtime?.dispose();
    this.runtime = undefined;
  }

  private snapshotResult(): CodexQuickJsCellResult {
    const slice = this.outputs.slice(this.cursor);
    this.cursor = this.outputs.length;
    return {
      cellId: this.cellId,
      status: this.status,
      outputs: slice,
      ...(this.error !== undefined ? { error: this.error } : {}),
    };
  }

  private watchMainPromise(context: QuickJSContext, mainValue: QuickJSHandle): void {
    const promiseCtor = context.getProp(context.global, "Promise");
    const resolveMethod = context.getProp(promiseCtor, "resolve");
    const wrapped = context.callFunction(resolveMethod, promiseCtor, mainValue);
    resolveMethod.dispose();
    promiseCtor.dispose();
    if (wrapped.error) {
      const err = context.dump(wrapped.error);
      wrapped.error.dispose();
      this.finish("failed", formatError(err));
      return;
    }

    const onFulfill = context.newFunction("__onFulfill", () => {
      this.finish("completed");
    });
    const onReject = context.newFunction("__onReject", (reason) => {
      this.finish("failed", formatError(reason ? context.dump(reason) : "Unknown error"));
    });
    const thenMethod = context.getProp(wrapped.value, "then");
    const chained = context.callFunction(thenMethod, wrapped.value, onFulfill, onReject);
    thenMethod.dispose();
    wrapped.value.dispose();
    onFulfill.dispose();
    onReject.dispose();
    if (chained.error) {
      const err = context.dump(chained.error);
      chained.error.dispose();
      this.finish("failed", formatError(err));
      return;
    }
    chained.value.dispose();
  }

  private pumpJobs(): void {
    if (!this.runtime || this.isFinished) return;
    while (!this.isFinished && this.runtime.hasPendingJob()) {
      const result = this.runtime.executePendingJobs();
      if (result.error) {
        const err = this.context ? this.context.dump(result.error) : "Job execution failed";
        result.error.dispose();
        this.finish("failed", formatError(err));
        return;
      }
    }
    if (!this.isFinished && this.pendingHostCalls === 0 && this.timers.size === 0) {
      this.finish("failed", "Script exited with unresolved top-level await");
    }
  }

  private installGlobals(context: QuickJSContext): void {
    const installFn = (name: string, fn: (...args: QuickJSHandle[]) => QuickJSHandle | void) => {
      const handle = context.newFunction(name, fn);
      context.setProp(context.global, name, handle);
      handle.dispose();
    };

    installFn("text", (val) => {
      this.outputs.push({ type: "text", text: formatTextValue(val ? context.dump(val) : undefined) });
    });
    for (const kind of ["image", "audio"] as const) {
      installFn(kind, (val) => {
        this.outputs.push(parseMediaInput(kind, val ? context.dump(val) : undefined));
      });
    }
    installFn("generatedImage", (val) => {
      const raw = val ? context.dump(val) : undefined;
      if (typeof raw !== "object" || raw === null) {
        throw new TypeError("generatedImage() requires an object with image_url");
      }
      const record = raw as Record<string, unknown>;
      this.outputs.push(parseMediaInput("image", record["image_url"]));
      if (typeof record["output_hint"] === "string" && record["output_hint"].length > 0) {
        this.outputs.push({ type: "text", text: record["output_hint"] });
      }
    });
    installFn("content", (val) => {
      this.outputs.push(parseContentBlock(val ? context.dump(val) : undefined));
    });
    installFn("store", (keyHandle, valHandle) => {
      const key = keyHandle ? context.dump(keyHandle) : undefined;
      if (typeof key !== "string") throw new TypeError("store(key, value) requires a string key");
      const raw = valHandle ? context.dump(valHandle) : undefined;
      if (raw === undefined) throw new TypeError("store(key, value) cannot store undefined");
      this.pendingWrites.set(key, JSON.parse(JSON.stringify(raw)) as unknown);
    });
    installFn("load", (keyHandle) => {
      const key = keyHandle ? context.dump(keyHandle) : undefined;
      if (typeof key !== "string") throw new TypeError("load(key) requires a string key");
      const value = this.pendingWrites.has(key)
        ? this.pendingWrites.get(key)
        : this.sessionStore.get(key);
      return toQuickJsValue(context, value);
    });
    installFn("yield_control", () => {
      if (this.yieldWake) {
        this.yieldWake();
      } else {
        this.yieldRequested = true;
      }
    });

    installFn("notify", (val) => {
      const text = formatTextValue(val ? context.dump(val) : undefined);
      if (text.trim().length === 0) {
        throw new TypeError("notify expects non-empty text");
      }
      this.options.onNotify?.(text);
    });
    installFn("exit", () => {
      this.finish("completed");
    });

    installFn("setTimeout", (fnHandle, delayHandle) => {
      if (!fnHandle || context.typeof(fnHandle) !== "function") {
        throw new TypeError("setTimeout requires a callback function");
      }
      const id = this.nextTimerId++;
      const delayMs = delayHandle ? Math.max(0, Number(context.dump(delayHandle)) || 0) : 0;
      const retainedFn = fnHandle.dup();
      const timer = setTimeout(() => {
        const entry = this.timers.get(id);
        if (!entry) return;
        this.timers.delete(id);
        if (this.context && !this.isFinished) {
          const res = this.context.callFunction(entry.fn, this.context.undefined);
          entry.fn.dispose();
          if (res.error) {
            const err = this.context.dump(res.error);
            res.error.dispose();
            this.finish("failed", formatError(err));
            return;
          }
          res.value.dispose();
          this.pumpJobs();
        } else {
          entry.fn.dispose();
        }
      }, delayMs);
      this.timers.set(id, { timer, fn: retainedFn });
      return context.newNumber(id);
    });
    installFn("clearTimeout", (idHandle) => {
      const id = idHandle ? Number(context.dump(idHandle)) : NaN;
      const entry = this.timers.get(id);
      if (entry) {
        this.timers.delete(id);
        clearTimeout(entry.timer);
        entry.fn.dispose();
      }
    });

    const allToolsHandle = toQuickJsValue(context, this.options.tools ?? []);
    context.setProp(context.global, "ALL_TOOLS", allToolsHandle);
    allToolsHandle.dispose();

    const toolsObj = context.newObject();
    for (const tool of this.options.tools ?? []) {
      const toolFn = context.newFunction(tool.name, (argHandle) => {
        if (!this.options.onToolCall) {
          throw new Error(`Tool '${tool.name}' cannot be invoked: no tool handler configured`);
        }
        const deferred = context.newPromise();
        this.pendingDeferreds.add(deferred);
        this.pendingHostCalls++;
        void this.options
          .onToolCall(tool.name, argHandle ? context.dump(argHandle) : undefined, this.abortController.signal)
          .then(
            (result) => {
              this.pendingHostCalls--;
              if (this.isFinished || !this.context) return;
              const val = toQuickJsValue(this.context, result);
              deferred.resolve(val);
              val.dispose();
            },
            (err) => {
              this.pendingHostCalls--;
              if (this.isFinished || !this.context) return;
              const errHandle = this.context.newError(err instanceof Error ? err.message : String(err));
              deferred.reject(errHandle);
              errHandle.dispose();
            },
          )
          .finally(() => {
            this.pendingDeferreds.delete(deferred);
            if (!this.isFinished) this.pumpJobs();
          });
        void deferred.settled.then(() => deferred.dispose());
        return deferred.handle;
      });
      context.setProp(toolsObj, tool.name, toolFn);
      toolFn.dispose();
    }
    context.setProp(context.global, "tools", toolsObj);
    toolsObj.dispose();
  }
}
