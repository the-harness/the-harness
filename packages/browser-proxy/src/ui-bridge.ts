import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { basename, extname } from "node:path";
import { fileURLToPath } from "node:url";
import { instrumentEvalTimeout } from "@harness/browser-ast";
import {
  BrowserSessionManager,
  type BrowserConsoleEntry,
  type BrowserScreenshotOptions,
  type BrowserScreenshotResult,
} from "@harness/browser";
import { bundleEsm } from "@harness/bundler";
import { inject, optionalInject, type Scope } from "@harness/di";
import { pushStream } from "@harness/stream";
import { onScopeDispose, readonly, ref, shallowRef, type Ref } from "reactivity";
import {
  BrowserSession,
  type BrowserDialogEvent,
  type BrowserUiBridgeCommand,
  type EvalError,
  type EvalOptions,
  type EvalResult,
} from "./contract.ts";
import { BrowserProxyConfigToken, BrowserProxyService } from "./index.ts";

export interface RegisterBrowserSessionInput {
  readonly agentGrant: string | null;
  readonly sessionId: string;
  readonly clientId?: string;
  readonly url?: string;
  readonly title?: string;
}

export interface UpdateBrowserClientStateInput {
  readonly clientId: string;
  readonly canOpenTabs: boolean;
  readonly activeOwnerId?: string | null;
  readonly visible?: boolean;
  readonly focused?: boolean;
}

export interface UpdateBrowserSessionStateInput {
  readonly agentGrant: string;
  readonly dialog?: BrowserDialogEvent | null;
  readonly sessionId: string;
  readonly url?: string;
  readonly title?: string;
  readonly loading?: boolean;
}

export interface ReportCommandResultInput {
  readonly commandId: string;
  readonly ok: boolean;
  readonly value?: unknown;
  readonly error?: EvalError;
}

export interface EnsureActiveSessionOptions {
  readonly standaloneOpener?: (url: string, sessionId: string) => Promise<void> | void;
  readonly token?: string;
}

interface PendingCommand {
  readonly sessionId?: string;
  readonly timer: ReturnType<typeof setTimeout>;
  readonly resolve: (result: ReportCommandResultInput) => void;
  readonly reject: (err: Error) => void;
}

class RemoteUiBrowserSession extends BrowserSession {
  private readonly _url: Ref<string>;
  private readonly _title: Ref<string>;
  private readonly _loading: Ref<boolean>;
  private readonly _dialogs = shallowRef<readonly BrowserDialogEvent[]>([]);
  private readonly sentModules = new Map<string, string>();
  private readonly dispatch: (
    type: BrowserUiBridgeCommand["type"],
    payload: Record<string, unknown>,
    timeoutMs: number,
  ) => Promise<ReportCommandResultInput>;

  readonly url: Readonly<Ref<string>>;
  readonly title: Readonly<Ref<string>>;
  readonly loading: Readonly<Ref<boolean>>;
  readonly dialogs: Readonly<Ref<readonly BrowserDialogEvent[]>>;
  readonly pendingDialog: Readonly<Ref<BrowserDialogEvent | null>> = readonly(
    shallowRef<BrowserDialogEvent | null>(null),
  );
  readonly lastHttpStatus: Readonly<Ref<number | null>> = readonly(
    shallowRef<number | null>(null),
  );

  constructor(
    readonly id: string,
    readonly agentGrant: string | null,
    initialUrl: string,
    initialTitle: string,
    dispatch: (
      type: BrowserUiBridgeCommand["type"],
      payload: Record<string, unknown>,
      timeoutMs: number,
    ) => Promise<ReportCommandResultInput>,
  ) {
    super();
    this._url = ref(initialUrl);
    this._title = ref(initialTitle);
    this._loading = ref(false);
    this.url = readonly(this._url);
    this.title = readonly(this._title);
    this.loading = readonly(this._loading);
    this.dialogs = readonly(this._dialogs);
    this.dispatch = dispatch;
  }

  updateState(input: {
    readonly dialog?: BrowserDialogEvent | null;
    readonly url?: string;
    readonly title?: string;
    readonly loading?: boolean;
  }): void {
    if (input.dialog !== undefined) this._dialogs.value = input.dialog ? [input.dialog] : [];
    if (input.url !== undefined) this._url.value = input.url;
    if (input.title !== undefined) this._title.value = input.title;
    if (input.loading !== undefined) this._loading.value = input.loading;
  }

  async navigate(url: string): Promise<void> {
    const res = await this.dispatch("navigate", { url }, 35_000);
    if (!res.ok) {
      throw new Error(res.error?.message ?? `Failed to navigate to ${url}`);
    }
    if (res.value && typeof res.value === "object") {
      const val = res.value as { url?: unknown; title?: unknown };
      this.updateState({
        url: typeof val.url === "string" && val.url ? val.url : url,
        ...(typeof val.title === "string" ? { title: val.title } : {}),
      });
    } else {
      this.updateState({ url });
    }
  }

  reload(): void {
    void this.dispatch("reload", {}, 15_000).catch(() => {});
  }

  async goBack(): Promise<void> {
    const res = await this.eval("history.back()", { activity: "Going back" });
    if (!res.ok) {
      throw new Error(res.error?.message ?? "Failed to go back");
    }
  }

  async goForward(): Promise<void> {
    const res = await this.eval("history.forward()", { activity: "Going forward" });
    if (!res.ok) {
      throw new Error(res.error?.message ?? "Failed to go forward");
    }
  }

  async eval<T = unknown>(code: string, options: EvalOptions = {}): Promise<EvalResult<T>> {
    const evalTimeoutMs = options.timeoutMs ?? 15_000;
    const timeoutMs = evalTimeoutMs + 5_000;
    const guardedCode = instrumentEvalTimeout(code, evalTimeoutMs);
    const res = await this.dispatch(
      "eval",
      {
        code: guardedCode,
        activity: options.activity ?? "Running JavaScript",
        ...(options.frameId !== undefined ? { frameId: options.frameId } : {}),
        ...(options.args !== undefined ? { args: options.args } : {}),
        ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
      },
      timeoutMs,
    );
    return {
      ok: res.ok,
      value: res.value as T | undefined,
      error: res.error,
    };
  }

  async ensureModule(id: string, code: string): Promise<void> {
    const cached = this.sentModules.get(id) === code;
    let res = await this.dispatch("ensureModule", cached ? { id } : { id, code }, 20_000);
    if (cached && res.ok && res.value === false) {
      // HMR can replace the UI bridge while the session and grant survive.
      res = await this.dispatch("ensureModule", { id, code }, 20_000);
    }
    if (!res.ok) {
      throw new Error(res.error?.message ?? `Failed to load client module: ${id}`);
    }
    if (res.value === true) this.sentModules.set(id, code);
  }

  async screenshot(options: BrowserScreenshotOptions = {}): Promise<BrowserScreenshotResult> {
    const bundle = await loadScreenshotClientBundle();
    await this.ensureModule(SCREENSHOT_MODULE_ID, bundle);
    let res = await this.eval<BrowserScreenshotResult | null>(
      `return __harnessModule("browser-screenshot")?.captureScreenshot(__args[0]) ?? null;`,
      { args: [options], timeoutMs: 20_000, activity: "Taking screenshot" },
    );
    if (res.ok && res.value === null) {
      await this.ensureModule(SCREENSHOT_MODULE_ID, bundle);
      res = await this.eval<BrowserScreenshotResult | null>(
        `return __harnessModule("browser-screenshot")?.captureScreenshot(__args[0]) ?? null;`,
        { args: [options], timeoutMs: 20_000, activity: "Taking screenshot" },
      );
    }
    if (!res.ok || !res.value) {
      throw new Error(res.error?.message ?? "Failed to capture browser screenshot.");
    }
    return res.value;
  }

  async handleDialog(accept: boolean, promptText?: string): Promise<BrowserDialogEvent | null> {
    const policy = { confirm: accept, prompt: accept ? (promptText ?? "") : null };
    const res = await this.eval(
      `window.__HARNESS_DIALOG_POLICY__ = ${JSON.stringify(policy)};`,
      { activity: "Arming dialog policy" },
    );
    if (!res.ok) {
      throw new Error(res.error?.message ?? "Failed to arm dialog policy");
    }
    return null;
  }

  async uploadFiles(
    paths: readonly string[],
    target?: { readonly ref?: string; readonly selector?: string },
  ): Promise<number> {
    if (paths.length === 0) {
      throw new Error("paths must contain at least one file path.");
    }
    const payloads = await Promise.all(
      paths.map(async (filePath) => {
        const buf = await readFile(filePath);
        return {
          name: basename(filePath),
          type: inferUploadMimeType(filePath),
          base64: buf.toString("base64"),
        };
      }),
    );
    const res = await this.eval<{ readonly fileCount: number }>(
      `const [files, target] = __args;
let el = null;
if (target?.ref) {
  const ax = typeof __harnessModule === "function" ? (__harnessModule("browser-ax") ?? __harnessModule("ax")) : null;
  el = ax?.getElementByRef?.(target.ref) ?? null;
}
if (!el && target?.selector) {
  el = document.querySelector(target.selector);
}
if (!el && !target?.ref && !target?.selector) {
  el = document.querySelector('input[type="file"]');
}
if (!el || el.tagName.toLowerCase() !== "input" || (el.type || "").toLowerCase() !== "file") {
  throw new Error("Target file input element not found.");
}
const dt = new DataTransfer();
for (const f of files) {
  const bin = atob(f.base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  dt.items.add(new File([bytes], f.name, { type: f.type }));
}
el.files = dt.files;
el.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
el.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
return { fileCount: dt.files.length };`,
      { args: [payloads, target ?? {}], activity: "Uploading files" },
    );
    if (!res.ok || !res.value) {
      throw new Error(res.error?.message ?? "Failed to upload files.");
    }
    return res.value.fileCount;
  }

  async getConsoleLogs(options?: {
    readonly level?: "all" | "errors" | "network";
    readonly limit?: number;
  }): Promise<readonly BrowserConsoleEntry[]> {
    const level = options?.level ?? "all";
    const limit = Math.max(1, Math.min(options?.limit ?? 50, 200));
    const res = await this.eval<readonly BrowserConsoleEntry[]>(
      `const [level, limit] = __args;
const all = Array.isArray(window.__HARNESS_CONSOLE_LOGS__) ? window.__HARNESS_CONSOLE_LOGS__ : [];
const filtered = level === "errors"
  ? all.filter((e) => e.level === "error")
  : level === "network"
    ? all.filter((e) => e.level === "network")
    : all;
return filtered.slice(-limit);`,
      { args: [level, limit], activity: "Reading console logs" },
    );
    if (!res.ok) {
      throw new Error(res.error?.message ?? "Failed to read console logs.");
    }
    return Array.isArray(res.value) ? res.value : [];
  }

  consumeOpenedSessions(): readonly string[] {
    return [];
  }
}

const MIME_BY_EXT: Readonly<Record<string, string>> = {
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".json": "application/json",
  ".csv": "text/csv",
  ".html": "text/html",
  ".htm": "text/html",
  ".css": "text/css",
  ".js": "text/javascript",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".pdf": "application/pdf",
  ".zip": "application/zip",
};

function inferUploadMimeType(filePath: string): string {
  return MIME_BY_EXT[extname(filePath).toLowerCase()] ?? "application/octet-stream";
}

const SCREENSHOT_MODULE_ID = "browser-screenshot";
let cachedScreenshotBundlePromise: Promise<string> | null = null;

function loadScreenshotClientBundle(): Promise<string> {
  if (!cachedScreenshotBundlePromise) {
    cachedScreenshotBundlePromise = (async () => {
      const entry = fileURLToPath(new URL("./client/screenshot-module.ts", import.meta.url));
      const bundle = await bundleEsm({ entry, platform: "browser" });
      const entryAsset = bundle.assets[bundle.entry];
      if (!entryAsset) {
        throw new Error("Failed to bundle @harness/browser-proxy screenshot module.");
      }
      const rawCode = Buffer.from(entryAsset.code)
        .toString("utf8")
        .replace(/\bexport\s*\{\s*\}\s*;?\s*$/, "");
      return `((__harnessPrivateRuntime) => {\n${rawCode}\n})(typeof __harnessProxyRuntime !== "undefined" ? __harnessProxyRuntime : typeof __harnessPrivateRuntime !== "undefined" ? __harnessPrivateRuntime : undefined);`;
    })().catch((err) => {
      cachedScreenshotBundlePromise = null;
      throw err;
    });
  }
  return cachedScreenshotBundlePromise;
}

export class BrowserUiBridgeService {
  private readonly sessionManager = inject(BrowserSessionManager);
  private readonly proxy = inject(BrowserProxyService);
  private readonly proxyConfig = optionalInject(BrowserProxyConfigToken);
  private _hostOrigin: string | undefined;

  private readonly listeners = new Set<(cmd: BrowserUiBridgeCommand) => void>();
  private readonly clientListeners = new Map<string, (cmd: BrowserUiBridgeCommand) => void>();
  private readonly clientStates = new Map<
    string,
    {
      readonly canOpenTabs: boolean;
      readonly activeOwnerId: string | null;
      readonly visible: boolean;
      readonly focused: boolean;
      readonly updatedAt: number;
    }
  >();
  private readonly sessionOwners = new Map<string, string>();
  private readonly remoteSessions = new Map<string, RemoteUiBrowserSession>();
  private readonly pendingCommands = new Map<string, PendingCommand>();
  private readonly sessionWaiters = new Map<
    string,
    {
      readonly resolve: (scope: Scope) => void;
      readonly reject: (err: Error) => void;
      readonly timer: ReturnType<typeof setTimeout>;
    }
  >();
  private cmdSeq = 0;
  private disposed = false;

  constructor() {
    onScopeDispose(() => {
      this.disposed = true;
      this.listeners.clear();
      this.clientListeners.clear();
      this.clientStates.clear();
      this.sessionOwners.clear();
      this.remoteSessions.clear();
      for (const pending of this.pendingCommands.values()) {
        clearTimeout(pending.timer);
        pending.reject(new Error("BrowserUiBridgeService disposed"));
      }
      this.pendingCommands.clear();
      for (const waiter of this.sessionWaiters.values()) {
        clearTimeout(waiter.timer);
        waiter.reject(new Error("BrowserUiBridgeService disposed"));
      }
      this.sessionWaiters.clear();
    });
  }

  get hasConnectedClient(): boolean {
    return this.listeners.size > 0;
  }

  connectCommandStream(
    signal?: AbortSignal,
    clientId?: string,
  ): AsyncIterable<BrowserUiBridgeCommand> {
    return pushStream<BrowserUiBridgeCommand>(async (push) => {
      if (this.disposed || signal?.aborted) return;
      this.listeners.add(push);
      if (clientId) {
        this.clientListeners.set(clientId, push);
      }
      try {
        await new Promise<void>((resolve) => {
          const onAbort = () => resolve();
          signal?.addEventListener("abort", onAbort, { once: true });
          const interval = setInterval(() => {
            if (this.disposed || signal?.aborted) {
              clearInterval(interval);
              signal?.removeEventListener("abort", onAbort);
              resolve();
            }
          }, 500);
          interval.unref?.();
        });
      } finally {
        this.listeners.delete(push);
        if (clientId && this.clientListeners.get(clientId) === push) {
          this.clientListeners.delete(clientId);
          this.clientStates.delete(clientId);
        }
      }
    });
  }

  registerHostOrigin(origin: string): void {
    this.proxy.registerHostOrigin(origin);
    this._hostOrigin = origin;
  }

  updateClientState(input: UpdateBrowserClientStateInput): void {
    this.clientStates.set(input.clientId, {
      canOpenTabs: input.canOpenTabs,
      activeOwnerId: input.activeOwnerId ?? null,
      visible: input.visible ?? true,
      focused: input.focused ?? false,
      updatedAt: Date.now(),
    });
  }

  registerSession(input: RegisterBrowserSessionInput): Scope {
    const { sessionId, url = "", title = "", clientId } = input;
    // Preserve existing scope on WS reconnect / HMR re-sync when the grant is unchanged.
    const existingRemote = this.remoteSessions.get(sessionId);
    const existingScope = this.sessionManager.getScope(sessionId);
    if (
      existingRemote &&
      existingScope &&
      !existingScope.isDisposed &&
      existingRemote.agentGrant === input.agentGrant
    ) {
      if (clientId) this.sessionOwners.set(sessionId, clientId);
      existingRemote.updateState({ url, title });
      const waiter = this.sessionWaiters.get(sessionId);
      if (waiter) {
        this.sessionWaiters.delete(sessionId);
        clearTimeout(waiter.timer);
        waiter.resolve(existingScope);
      }
      return existingScope;
    }

    // A new grant gets a fresh scope. Services holding the old scope must never inherit it.
    this.unregisterSession(sessionId);
    if (clientId) this.sessionOwners.set(sessionId, clientId);
    const remote: RemoteUiBrowserSession = new RemoteUiBrowserSession(
      sessionId,
      input.agentGrant,
      url,
      title,
      (type, payload, timeoutMs) => {
        if (this.remoteSessions.get(sessionId) !== remote) {
          return Promise.reject(new Error("Browser control revoked"));
        }
        return this.dispatchCommand({ sessionId, type, payload }, timeoutMs);
      },
    );
    this.remoteSessions.set(sessionId, remote);
    const scope = this.sessionManager.createSession(remote, { id: sessionId });
    scope.onDispose(() => {
      if (this.remoteSessions.get(sessionId) !== remote) return;
      this.remoteSessions.delete(sessionId);
      this.sessionOwners.delete(sessionId);
      for (const [id, pending] of this.pendingCommands) {
        if (pending.sessionId !== sessionId) continue;
        this.pendingCommands.delete(id);
        clearTimeout(pending.timer);
        pending.reject(new Error("Browser control revoked"));
      }
    });

    const waiter = this.sessionWaiters.get(sessionId);
    if (waiter) {
      this.sessionWaiters.delete(sessionId);
      clearTimeout(waiter.timer);
      waiter.resolve(scope);
    }
    return scope;
  }

  unregisterSession(sessionId: string, clientId?: string): void {
    if (clientId && this.sessionOwners.get(sessionId) !== clientId) return;
    if (this.remoteSessions.has(sessionId)) this.sessionManager.closeSession(sessionId);
  }

  updateSessionState(input: UpdateBrowserSessionStateInput): void {
    const remote = this.remoteSessions.get(input.sessionId);
    if (remote?.agentGrant && remote.agentGrant === input.agentGrant) remote.updateState(input);
  }

  reportCommandResult(result: ReportCommandResultInput): void {
    const pending = this.pendingCommands.get(result.commandId);
    if (!pending) return;
    this.pendingCommands.delete(result.commandId);
    clearTimeout(pending.timer);
    pending.resolve(result);
  }

  dispatchCommand(
    cmd: Omit<BrowserUiBridgeCommand, "commandId">,
    timeoutMs = 30_000,
  ): Promise<ReportCommandResultInput> {
    const agentGrant = cmd.sessionId ? this.remoteSessions.get(cmd.sessionId)?.agentGrant : null;
    if (
      cmd.type !== "openTab" &&
      (!agentGrant || (cmd.agentGrant && cmd.agentGrant !== agentGrant))
    ) {
      return Promise.reject(
        new Error("Browser control revoked. Choose Allow Agent in the browser tab to resume."),
      );
    }
    const listener = this.getTargetListener(cmd.sessionId, cmd.type);
    if (!listener) {
      return Promise.reject(
        new Error("No connected In-App Browser UI client. Open the web UI first."),
      );
    }

    const commandId = `bcmd_${Date.now()}_${++this.cmdSeq}`;
    return new Promise<ReportCommandResultInput>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingCommands.delete(commandId);
        reject(new Error(`Browser UI bridge command '${cmd.type}' timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      this.pendingCommands.set(commandId, { sessionId: cmd.sessionId, timer, resolve, reject });
      listener({ ...cmd, commandId, agentGrant: agentGrant ?? undefined });
    });
  }

  async ensureActiveSession(
    initialUrl?: string,
    requestedId?: string,
    options?: EnsureActiveSessionOptions,
  ): Promise<Scope> {
    const active = requestedId
      ? this.sessionManager.getScope(requestedId)
      : this.sessionManager.activeScope.value;
    if (active && !active.isDisposed) return active;

    const sessionId = requestedId ?? randomUUID();
    if (this.sessionWaiters.has(sessionId)) throw new Error("Browser tab is still opening");

    if (options?.standaloneOpener) {
      const baseOrigin = this._hostOrigin ?? this.proxyConfig?.value.hostOrigin;
      if (!baseOrigin) {
        throw new Error("No known Harness web origin for standalone browser tab");
      }
      const target = new URL(baseOrigin);
      target.searchParams.set("mode", "browser");
      target.searchParams.set("sessionId", sessionId);
      if (initialUrl) target.searchParams.set("url", initialUrl);
      if (options.token) target.searchParams.set("token", options.token);

      const registration = new Promise<Scope>((resolve, reject) => {
        this.sessionWaiters.set(sessionId, {
          resolve,
          reject,
          timer: setTimeout(
            () => reject(new Error("Timed out waiting for standalone Browser tab registration")),
            30_000,
          ),
        });
      });
      try {
        await options.standaloneOpener(target.toString(), sessionId);
        const scope = await registration;
        await scope.ready();
        return scope;
      } finally {
        const waiter = this.sessionWaiters.get(sessionId);
        if (waiter) clearTimeout(waiter.timer);
        this.sessionWaiters.delete(sessionId);
      }
    }

    if (!this.hasConnectedClient) {
      throw new Error("No connected In-App Browser UI client. Open the web UI first.");
    }

    const registration = new Promise<Scope>((resolve, reject) => {
      this.sessionWaiters.set(sessionId, {
        resolve,
        reject,
        timer: setTimeout(
          () => reject(new Error("Timed out waiting for Browser tab registration")),
          15_000,
        ),
      });
    });
    try {
      const opened = this.dispatchCommand(
        {
          type: "openTab",
          sessionId,
          payload: initialUrl ? { url: initialUrl } : {},
        },
        15_000,
      ).then((result) => {
        if (!result.ok) throw new Error(result.error?.message ?? "UI failed to open Browser tab");
      });
      const [scope] = await Promise.all([registration, opened]);
      await scope.ready();
      return scope;
    } finally {
      const waiter = this.sessionWaiters.get(sessionId);
      if (waiter) clearTimeout(waiter.timer);
      this.sessionWaiters.delete(sessionId);
    }
  }

  private getTargetListener(
    sessionId?: string,
    type?: BrowserUiBridgeCommand["type"],
  ): ((cmd: BrowserUiBridgeCommand) => void) | undefined {
    if (sessionId) {
      const ownerId = this.sessionOwners.get(sessionId);
      if (ownerId) return this.clientListeners.get(ownerId);
    }
    return this.getActiveListener(sessionId, type === "openTab");
  }

  private getActiveListener(
    sessionId?: string,
    requireTabSupport = false,
  ): ((cmd: BrowserUiBridgeCommand) => void) | undefined {
    if (this.clientListeners.size > 0) {
      const requestedOwnerId =
        sessionId && sessionId.startsWith("chat-") ? sessionId.split(":")[0] : undefined;
      let bestListener: ((cmd: BrowserUiBridgeCommand) => void) | undefined;
      let bestScore = -1;
      let order = 0;
      for (const [clientId, listener] of this.clientListeners) {
        order += 1;
        const state = this.clientStates.get(clientId);
        if (requireTabSupport && state && !state.canOpenTabs) continue;
        const ownerMatch =
          requestedOwnerId !== undefined && state?.activeOwnerId === requestedOwnerId ? 1 : 0;
        const focused = state?.focused ? 1 : 0;
        const visible = state ? (state.visible ? 1 : 0) : 1;
        const score = ownerMatch * 1_000_000 + focused * 100_000 + visible * 10_000 + order;
        if (score > bestScore) {
          bestScore = score;
          bestListener = listener;
        }
      }
      if (bestListener || requireTabSupport) return bestListener;
    }
    let last: ((cmd: BrowserUiBridgeCommand) => void) | undefined;
    for (const listener of this.listeners) {
      last = listener;
    }
    return last;
  }
}
