import type { CodexQuickJsRuntimeService } from "@harness/codex-quickjs-runtime";

export const TOWER_EXEC_TOOL_NAME = "TowerExec" as const;
export const TOWER_EXEC_DEFAULT_TIMEOUT_MS = 60_000;
export const TOWER_EXEC_MAX_TIMEOUT_MS = 120_000;
export const TOWER_EXEC_MAX_OPS = 64;
export const TOWER_EXEC_MAX_OUTPUT_CHARS = 12_000;
export const TOWER_EXEC_MAX_OUTPUT_LINES = 500;
const TOWER_EXEC_MAX_SLEEP_MS = 5_000;
const TOWER_EXEC_MAX_CONSECUTIVE_SLEEP_MS = 15_000;

export interface TowerSandboxRunOptions {
  readonly runtime: CodexQuickJsRuntimeService;
  readonly code: string;
  readonly methods: readonly string[];
  readonly dispatch: (method: string, args: unknown, signal: AbortSignal) => Promise<unknown>;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

export interface TowerSandboxRunResult {
  readonly output: string;
  readonly isError: boolean;
  readonly truncated?: boolean;
}

function methodToToolKey(method: string): string {
  return method.replaceAll(".", "_");
}

function buildTowerScript(code: string, methods: readonly string[]): string {
  const methodEntries = methods.map((m) => [m, methodToToolKey(m)] as const);
  return `
const __towerHostTools = globalThis.tools;
const __towerEmitText = globalThis.text;
let __towerConsecutiveSleepMs = 0;

function __towerFormatValue(value) {
  if (typeof value === "string") return value;
  if (value === undefined) return "undefined";
  if (value === null || typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
    return String(value);
  }
  if (value instanceof Error) return value.stack || value.message || String(value);
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function __towerEmitLog(level, args) {
  const line = args.map(__towerFormatValue).join(" ");
  __towerEmitText(level === "error" || level === "warn" ? "[" + level + "] " + line : line);
}

globalThis.console = {
  log: (...args) => __towerEmitLog("log", args),
  info: (...args) => __towerEmitLog("info", args),
  warn: (...args) => __towerEmitLog("warn", args),
  error: (...args) => __towerEmitLog("error", args),
  debug: (...args) => __towerEmitLog("debug", args),
};

globalThis.sleep = function sleep(ms) {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) {
    return Promise.reject(new TypeError("sleep(ms) requires a non-negative number"));
  }
  if (ms > ${String(TOWER_EXEC_MAX_SLEEP_MS)}) {
    return Promise.reject(new RangeError("sleep(ms) cannot exceed ${String(TOWER_EXEC_MAX_SLEEP_MS)}ms per call"));
  }
  if (__towerConsecutiveSleepMs + ms > ${String(TOWER_EXEC_MAX_CONSECUTIVE_SLEEP_MS)}) {
    return Promise.reject(new RangeError("sleep(ms) exceeded ${String(TOWER_EXEC_MAX_CONSECUTIVE_SLEEP_MS)}ms cumulative without an intervening tower action"));
  }
  __towerConsecutiveSleepMs += ms;
  return new Promise((resolve) => setTimeout(resolve, ms));
};

const __tower = {};
for (const [method, key] of ${JSON.stringify(methodEntries)}) {
  const fn = async (arg) => {
    __towerConsecutiveSleepMs = 0;
    return __towerHostTools[key](arg);
  };
  const parts = method.split(".");
  let target = __tower;
  for (let i = 0; i < parts.length - 1; i++) {
    const part = parts[i];
    if (!target[part]) target[part] = {};
    target = target[part];
  }
  target[parts[parts.length - 1]] = fn;
}
globalThis.tower = __tower;

const __towerReturn = await (async () => {
${code}
})();
if (__towerReturn !== undefined) {
  __towerEmitText("__TOWER_RETURN__:" + __towerFormatValue(__towerReturn));
}
`;
}

function formatSandboxOutputs(
  rawLines: readonly string[],
  error?: string,
): TowerSandboxRunResult {
  const stdoutLines: string[] = [];
  let returnLine: string | undefined;

  for (const entry of rawLines) {
    if (entry.startsWith("__TOWER_RETURN__:")) {
      returnLine = `return: ${entry.slice("__TOWER_RETURN__:".length)}`;
    } else {
      stdoutLines.push(entry);
    }
  }

  const sections: string[] = [];
  if (stdoutLines.length > 0) sections.push(stdoutLines.join("\n"));
  if (returnLine !== undefined) sections.push(returnLine);
  if (error !== undefined) sections.push(`Error: ${error}`);
  if (sections.length === 0) sections.push("(no output)");

  let combined = sections.join("\n\n");
  let truncated = false;

  const lines = combined.split("\n");
  if (lines.length > TOWER_EXEC_MAX_OUTPUT_LINES) {
    combined = lines.slice(0, TOWER_EXEC_MAX_OUTPUT_LINES).join("\n");
    truncated = true;
  }
  if (combined.length > TOWER_EXEC_MAX_OUTPUT_CHARS) {
    combined = combined.slice(0, TOWER_EXEC_MAX_OUTPUT_CHARS);
    truncated = true;
  }
  if (truncated) {
    combined += "\n\n[output truncated]";
  }

  return {
    output: combined,
    isError: error !== undefined,
    ...(truncated ? { truncated: true } : {}),
  };
}

/** Runs a Tower orchestration script in QuickJS-WASM via @harness/codex-quickjs-runtime. */
export async function runTowerSandbox(
  options: TowerSandboxRunOptions,
): Promise<TowerSandboxRunResult> {
  const keyToMethod = new Map<string, string>();
  const toolMetadata = options.methods.map((method) => {
    const key = methodToToolKey(method);
    keyToMethod.set(key, method);
    return { name: key };
  });

  const wrappedCode = buildTowerScript(options.code, options.methods);
  const result = await options.runtime.execute({
    code: wrappedCode,
    tools: toolMetadata,
    timeoutMs: options.timeoutMs ?? TOWER_EXEC_DEFAULT_TIMEOUT_MS,
    signal: options.signal,
    onToolCall: async (name, args, signal) => {
      const method = keyToMethod.get(name);
      if (!method) {
        throw new Error(`Unknown or disallowed tower api method: ${name}`);
      }
      return options.dispatch(method, args, signal);
    },
  });

  const textLines = result.outputs
    .filter((item): item is { readonly type: "text"; readonly text: string } => item.type === "text")
    .map((item) => item.text);

  const errorMessage =
    result.status === "failed" || result.status === "terminated"
      ? (result.error ?? `TowerExec ${result.status}`)
      : undefined;

  return formatSandboxOutputs(textLines, errorMessage);
}
