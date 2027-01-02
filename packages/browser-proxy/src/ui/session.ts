import type {
  BrowserConsoleEntry,
  BrowserScreenshotOptions,
  BrowserScreenshotResult,
} from "@harness/browser";
import { inject } from "@harness/di";
import { RpcClientService } from "@harness/rpc";
import { useOptionalService } from "@harness/ui-di";
import { computed, onScopeDispose, readonly, ref, shallowReactive, shallowRef } from "reactivity";
import type { Ref } from "reactivity";
import {
  BrowserProxyRpcContract,
  type BrowserAgentActivity,
  type BrowserDialogEvent,
  type BrowserSession,
  type EvalOptions,
  type EvalResult,
} from "../contract.ts";
import { decodeProxyHost } from "../origin-codec.ts";

export class UiBrowserService {
  private readonly _sessions = shallowRef<readonly BrowserSession[]>([]);
  private readonly _activeId = ref<string | null>(null);
  readonly viewports = shallowReactive(new Map<string, HTMLElement>());
  readonly hostedIds = shallowReactive(new Set<string>());

  // Deep readonly unwraps the nested refs used by the bridge's session watcher.
  readonly sessions: Readonly<Ref<readonly BrowserSession[]>> = computed(
    () => this._sessions.value,
  );
  readonly activeSession: Readonly<Ref<BrowserSession | null>> = computed(() => {
    const id = this._activeId.value;
    if (id) {
      const found = this._sessions.value.find((s) => s.id === id);
      if (found) return found;
    }
    return this._sessions.value[0] ?? null;
  });

  useSession(session: BrowserSession): void {
    const existing = this._sessions.value.filter((s) => s.id !== session.id);
    this._sessions.value = [...existing, session];
    if (!this._activeId.value) {
      this._activeId.value = session.id;
    }
    onScopeDispose(() => {
      // Remove by object identity so replacing a session with the same id doesn't remove the new one
      this._sessions.value = this._sessions.value.filter((s) => s !== session);
      if (this._activeId.value === session.id) {
        this._activeId.value = this._sessions.value[0]?.id ?? null;
      }
      if (!this._sessions.value.some((s) => s.id === session.id)) {
        this.hostedIds.delete(session.id);
        this.viewports.delete(session.id);
      }
    });
  }

  setViewport(sessionId: string, el: HTMLElement | null): void {
    if (el) {
      this.hostedIds.add(sessionId);
      this.viewports.set(sessionId, el);
    } else {
      this.viewports.delete(sessionId);
    }
  }
}

export interface BrowserSessionController extends BrowserSession {
  readonly navigationNotice: Readonly<Ref<string>>;
  readonly canGoBack: Readonly<Ref<boolean>>;
  readonly canGoForward: Readonly<Ref<boolean>>;
  readonly agentGrant: Readonly<Ref<string | null | undefined>>;
  readonly agentActivity: Readonly<Ref<BrowserAgentActivity | null>>;
  attachIframe(el: HTMLIFrameElement | null): void;
  goBack(): Promise<void>;
  goForward(): Promise<void>;
  stop(): void;
  setAgentActivity(activity: BrowserAgentActivity | null): void;
  allowAgentControl(): void;
  takeOverControl(): void;
}

const OPEN_URL_MIN_INTERVAL_MS = 500;
const OPEN_URL_WINDOW_MS = 10_000;
const OPEN_URL_MAX_PER_WINDOW = 3;

export function useBrowserSession(
  options: { readonly id?: string; readonly onOpenUrl?: (url: string) => void } = {},
): BrowserSessionController {
  const proxyRpc = (useOptionalService(RpcClientService) ?? inject(RpcClientService)).use(
    BrowserProxyRpcContract,
  );
  const uiBrowser = useOptionalService(UiBrowserService) ?? inject(UiBrowserService);

  const id =
    options.id ??
    `browser-session-${typeof crypto !== "undefined" && typeof crypto.randomUUID === "function" ? crypto.randomUUID().slice(0, 8) : Math.random().toString(36).slice(2, 10)}`;
  const iframeRef = shallowRef<HTMLIFrameElement | null>(null);
  const _url = ref("");
  const _title = ref("");
  const _loading = ref(false);
  const navigationNotice = ref("");
  const _dialogs = shallowRef<readonly BrowserDialogEvent[]>([]);
  // Only a fresh openTab command or Allow Agent can grant control of a restored chat tab.
  const agentGrant = ref<string | null | undefined>(id.startsWith("chat-") ? null : undefined);
  const _agentActivity = shallowRef<BrowserAgentActivity | null>(null);

  const historyStack = ref<string[]>([]);
  const historyIndex = ref(-1);
  let navigatingHistory = false;

  const canGoBack = computed(() => historyIndex.value > 0);
  const canGoForward = computed(
    () => historyIndex.value >= 0 && historyIndex.value < historyStack.value.length - 1,
  );

  function pushHistory(targetUrl: string): void {
    if (!targetUrl || navigatingHistory) return;
    const current = historyStack.value[historyIndex.value];
    if (current === targetUrl) return;
    const next = historyStack.value.slice(0, historyIndex.value + 1);
    next.push(targetUrl);
    historyStack.value = next;
    historyIndex.value = next.length - 1;
  }

  const pendingRpc = new Map<
    string,
    {
      readonly timer: ReturnType<typeof setTimeout>;
      readonly port: MessagePort;
      readonly resolve: (data: Record<string, unknown>) => void;
      readonly reject: (err: Error) => void;
    }
  >();
  let rpcSeq = 1;
  let navigationId = 0;
  let activeNavResolve: (() => void) | null = null;
  let mainPort: MessagePort | null = null;
  const installedModules = new Set<string>();
  let mainRegToken = "";
  let navEpoch = 0;
  let disposed = false;
  const openUrlTimestamps: number[] = [];
  const framePorts = new Map<string, MessagePort>();
  const pendingPortRegistrations = new Map<string, Promise<void>>();
  const mainPortWaiters = new Set<() => void>();
  const iframeWaiters = new Set<(el: HTMLIFrameElement | null) => void>();
  let proxySessionInfo: { readonly port: number; readonly sessionNonce: string } | null = null;
  let proxySessionInfoPromise: Promise<{
    readonly port: number;
    readonly sessionNonce: string;
  } | null> | null = null;

  function ensureProxySessionInfo(): Promise<{
    readonly port: number;
    readonly sessionNonce: string;
  } | null> {
    if (proxySessionInfo) return Promise.resolve(proxySessionInfo);
    if (!proxySessionInfoPromise) {
      proxySessionInfoPromise = proxyRpc
        .sessionInfo()
        .then((info) => {
          proxySessionInfo = info;
          return info;
        })
        .catch(() => {
          proxySessionInfoPromise = null;
          return null;
        });
    }
    return proxySessionInfoPromise;
  }

  void ensureProxySessionInfo();

  function verifyProxyEventOrigin(
    originStr: string,
    info: { readonly port: number; readonly sessionNonce: string } | null,
  ): string | null {
    if (!info || info.port <= 0 || !info.sessionNonce) return null;
    try {
      const u = new URL(originStr);
      const port = Number(u.port || (u.protocol === "https:" ? 443 : 80));
      if (port !== info.port) return null;
      return decodeProxyHost(u.hostname, info.sessionNonce);
    } catch {
      return null;
    }
  }

  function buildVerifiedUrl(verifiedOrigin: string, rawGuestUrl: unknown): string | null {
    if (typeof rawGuestUrl !== "string" || !rawGuestUrl) return null;
    try {
      const parsed = new URL(rawGuestUrl);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
      if (parsed.origin.toLowerCase() !== verifiedOrigin.toLowerCase()) return null;
      return `${verifiedOrigin}${parsed.pathname}${parsed.search}${parsed.hash}`;
    } catch {
      return null;
    }
  }

  function rejectPendingRpcForPort(deadPort: MessagePort, reason: string): void {
    for (const [reqId, entry] of pendingRpc.entries()) {
      if (entry.port !== deadPort) continue;
      pendingRpc.delete(reqId);
      clearTimeout(entry.timer);
      entry.reject(new Error(reason));
    }
  }

  function clearFramePorts(): void {
    navEpoch += 1;
    pendingPortRegistrations.clear();
    for (const port of framePorts.values()) {
      rejectPendingRpcForPort(port, "Page changed. Observe again before retrying.");
      try {
        port.close();
      } catch {}
    }
    framePorts.clear();
    mainPort = null;
    mainRegToken = "";
  }

  function resolveFramePath(sourceWin: Window | null, topIframeWin: Window): string | null {
    if (!sourceWin) return null;
    if (sourceWin === topIframeWin) return "main";
    const segments: string[] = [];
    let cur: Window | null = sourceWin;
    let depth = 0;
    while (cur && cur !== topIframeWin && depth < 16) {
      let parentWin: Window | null = null;
      try {
        parentWin = cur.parent;
      } catch {
        return null;
      }
      if (!parentWin || parentWin === cur) return null;
      let foundIdx = -1;
      try {
        const len = parentWin.length;
        for (let i = 0; i < len; i++) {
          if (parentWin[i] === cur) {
            foundIdx = i;
            break;
          }
        }
      } catch {
        return null;
      }
      if (foundIdx < 0) return null;
      segments.unshift(`f${foundIdx + 1}`);
      cur = parentWin;
      depth++;
    }
    return cur === topIframeWin ? segments.join(":") : null;
  }

  function attachFramePort(framePath: string, port: MessagePort): void {
    // When a new top-level document registers "main" (e.g. in-page link navigation), drop stale
    // child frame ports left over from the previous document.
    if (framePath === "main") {
      for (const [k, p] of framePorts.entries()) {
        if (k === "main") continue;
        rejectPendingRpcForPort(p, "Child frame detached");
        try {
          p.close();
        } catch {}
        framePorts.delete(k);
      }
      for (const k of Array.from(pendingPortRegistrations.keys())) {
        if (k !== "main") pendingPortRegistrations.delete(k);
      }
    }
    const prev = framePorts.get(framePath);
    if (prev && prev !== port) {
      rejectPendingRpcForPort(prev, "Proxied frame navigated before RPC completed");
      try {
        prev.close();
      } catch {}
    }
    framePorts.set(framePath, port);
    if (framePath === "main") {
      mainPort = port;
      installedModules.clear();
      navigationNotice.value = "";
      if (mainPortWaiters.size > 0) {
        const waiters = [...mainPortWaiters];
        mainPortWaiters.clear();
        for (const resolve of waiters) resolve();
      }
    }
    port.onmessage = (event: MessageEvent) => {
      const data = event.data as Record<string, unknown> | null;
      if (!data || typeof data !== "object") return;

      if (
        (data.type === "__proxy_eval_result" ||
          data.type === "__proxy_ensure_module_result" ||
          data.type === "__proxy_invoke_frame_result") &&
        typeof data.requestId === "string" &&
        pendingRpc.has(data.requestId)
      ) {
        const entry = pendingRpc.get(data.requestId)!;
        if (entry.port !== port) return;
        pendingRpc.delete(data.requestId);
        clearTimeout(entry.timer);
        entry.resolve(data);
      }
    };
    port.start();
  }

  const onMessage = (event: MessageEvent) => {
    const iframe = iframeRef.value;
    const topIframeWin = iframe?.contentWindow;
    if (!iframe || !topIframeWin) return;

    const data = event.data as Record<string, unknown> | null;
    if (!data || typeof data !== "object") return;

    const eventOrigin = event.origin;
    const eventSource = event.source as Window | null;

    if (data.type === "__proxy_frame_register" && event.ports.length > 0) {
      const regToken = typeof data.regToken === "string" ? data.regToken : "";
      const port = event.ports[0]!;
      const framePath = resolveFramePath(eventSource, topIframeWin);
      // All tabs receive the same transferred port. Only its owning tab may consume or close it.
      if (!framePath) return;
      if (!regToken) {
        try {
          port.close();
        } catch {}
        return;
      }

      // Consume the server-minted one-time regToken before attaching so guest JS cannot hijack ports
      const regEpoch = navEpoch;
      const registration = (async () => {
        const info = await ensureProxySessionInfo();
        const verifiedOrigin = verifyProxyEventOrigin(eventOrigin, info);
        if (!verifiedOrigin || disposed || regEpoch !== navEpoch) {
          try {
            port.close();
          } catch {}
          return;
        }
        const ok = await proxyRpc
          .consumeFrameToken({ token: regToken, origin: eventOrigin })
          .catch(() => false);
        if (!ok || disposed || regEpoch !== navEpoch) {
          try {
            port.close();
          } catch {}
          return;
        }
        if (framePath === "main") {
          mainRegToken = regToken;
        }
        attachFramePort(framePath, port);
      })().finally(() => {
        if (pendingPortRegistrations.get(framePath) === registration) {
          pendingPortRegistrations.delete(framePath);
        }
      });
      pendingPortRegistrations.set(framePath, registration);
      return;
    }

    if (eventSource !== topIframeWin) return;

    const applyTopFrameMessage = (verifiedOrigin: string) => {
      if (data.type === "__proxy_open_url") {
        // Require focused/visible iframe in browser DOM and enforce sliding-window rate limits so a
        // malicious page cannot flood Harness with tabs via a postMessage loop.
        if (typeof document !== "undefined") {
          if (document.hidden || document.activeElement !== iframe) return;
        }
        const now = Date.now();
        while (openUrlTimestamps.length > 0 && now - openUrlTimestamps[0]! >= OPEN_URL_WINDOW_MS) {
          openUrlTimestamps.shift();
        }
        const lastTs = openUrlTimestamps[openUrlTimestamps.length - 1];
        if (
          (lastTs !== undefined && now - lastTs < OPEN_URL_MIN_INTERVAL_MS) ||
          openUrlTimestamps.length >= OPEN_URL_MAX_PER_WINDOW
        ) {
          return;
        }
        if (typeof data.url === "string" && data.url) {
          try {
            const parsed = new URL(data.url);
            if (/^https?:$/.test(parsed.protocol) && !parsed.username && !parsed.password) {
              openUrlTimestamps.push(now);
              if (options.onOpenUrl) {
                options.onOpenUrl(parsed.href);
              } else {
                void navigateInternal(parsed.href, true);
              }
            }
          } catch {}
        }
        return;
      }

      if (data.type === "__proxy_dialog") {
        const next: BrowserDialogEvent = {
          type:
            data.dialogType === "confirm" || data.dialogType === "prompt"
              ? data.dialogType
              : "alert",
          message: String(data.message ?? ""),
          defaultValue: data.defaultValue === undefined ? undefined : String(data.defaultValue),
          result:
            typeof data.result === "boolean" || typeof data.result === "string"
              ? data.result
              : undefined,
          timestamp: Date.now(),
        };
        _dialogs.value = [next, ..._dialogs.value].slice(0, 50);
        return;
      }

      if (data.type === "__proxy_frame_unload") {
        // Only drop mainPort if the unloading document is the one currently owning it.
        if (mainPort && typeof data.regToken === "string" && data.regToken === mainRegToken) {
          const deadPort = mainPort;
          mainPort = null;
          mainRegToken = "";
          framePorts.delete("main");
          rejectPendingRpcForPort(deadPort, "Proxied frame unloaded before RPC completed");
          try {
            deadPort.close();
          } catch {}
        }
        return;
      }

      if (data.type === "__proxy_url_change" || data.type === "__proxy_ready") {
        const verifiedUrl = buildVerifiedUrl(verifiedOrigin, data.url);
        if (!verifiedUrl) return;
        _url.value = verifiedUrl;
        pushHistory(verifiedUrl);
        if (typeof data.title === "string") _title.value = data.title;
        if (data.type === "__proxy_ready") {
          _loading.value = false;
          if (activeNavResolve) {
            const fn = activeNavResolve;
            activeNavResolve = null;
            fn();
          }
        }
      }
    };

    const syncVerifiedOrigin = verifyProxyEventOrigin(eventOrigin, proxySessionInfo);
    if (syncVerifiedOrigin) {
      applyTopFrameMessage(syncVerifiedOrigin);
    } else if (!proxySessionInfo) {
      void ensureProxySessionInfo().then((info) => {
        const verifiedOrigin = verifyProxyEventOrigin(eventOrigin, info);
        if (verifiedOrigin) applyTopFrameMessage(verifiedOrigin);
      });
    }
  };

  if (typeof window !== "undefined") {
    window.addEventListener("message", onMessage);
  }

  async function waitForMainPort(timeoutMs: number): Promise<void> {
    if (mainPort || disposed) return;
    await new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        mainPortWaiters.delete(done);
        resolve();
      };
      const timer = setTimeout(done, timeoutMs);
      mainPortWaiters.add(done);
    });
  }

  async function sendRpc(
    payload: Record<string, unknown>,
    timeoutMs: number,
    frameId?: string,
  ): Promise<Record<string, unknown>> {
    const targetPath = frameId && frameId !== "main" ? frameId : "main";
    const grant = agentGrant.value;
    const epoch = navEpoch;
    if (targetPath === "main" && !mainPort) {
      await waitForMainPort(Math.min(timeoutMs, 8_000));
    } else {
      const registration = pendingPortRegistrations.get(targetPath);
      if (registration) await registration;
    }
    if (disposed || grant !== agentGrant.value) throw new Error("Browser control revoked");
    if (epoch !== navEpoch) throw new Error("Page changed. Observe again before retrying.");
    return new Promise((resolve, reject) => {
      const port = targetPath === "main" ? mainPort : (framePorts.get(targetPath) ?? null);
      if (!port) {
        reject(new Error(`No active proxied frame channel for '${targetPath}'`));
        return;
      }
      const requestId = `rpc_${Date.now()}_${rpcSeq++}`;
      const timer = setTimeout(() => {
        pendingRpc.delete(requestId);
        reject(new Error(`Browser session RPC timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      pendingRpc.set(requestId, { timer, port, resolve, reject });
      port.postMessage({ ...payload, requestId });
    });
  }

  function cancelNavigation(): void {
    navigationId++;
    activeNavResolve?.();
    for (const done of iframeWaiters) done(null);
    for (const done of mainPortWaiters) done();
    navigatingHistory = false;
    _loading.value = false;
  }

  async function navigateInternal(url: string, recordHistory: boolean): Promise<void> {
    cancelNavigation();
    const current = navigationId;
    const grant = agentGrant.value;
    const cancelled = () => disposed || current !== navigationId || grant !== agentGrant.value;
    navigationNotice.value = "";
    _loading.value = true;
    navigatingHistory = !recordHistory;
    try {
      const encoded = await proxyRpc.encodeUrl({ url });
      if (cancelled()) return;
      _title.value = "";
      _dialogs.value = [];
      _url.value = encoded.targetUrl;
      if (recordHistory) {
        pushHistory(encoded.targetUrl);
      }

      let iframe = iframeRef.value;
      if (!iframe && !disposed) {
        iframe = await new Promise<HTMLIFrameElement | null>((resolve) => {
          let settled = false;
          const done = (el: HTMLIFrameElement | null) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            iframeWaiters.delete(done);
            resolve(el);
          };
          const timer = setTimeout(() => done(iframeRef.value), 5_000);
          iframeWaiters.add(done);
        });
      }
      if (cancelled()) return;
      if (!iframe) {
        navigationNotice.value = "Browser viewport unavailable. Reopen the tab to reconnect.";
        return;
      }

      await new Promise<void>((resolve) => {
        let settled = false;
        let loadGraceTimer: ReturnType<typeof setTimeout> | null = null;
        const finish = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (loadGraceTimer) clearTimeout(loadGraceTimer);
          iframe.removeEventListener("load", onLoad);
          if (activeNavResolve === finish) activeNavResolve = null;
          resolve();
        };
        const onLoad = () => {
          if (loadGraceTimer) clearTimeout(loadGraceTimer);
          loadGraceTimer = setTimeout(finish, 150);
        };
        const timer = setTimeout(finish, 25_000);

        activeNavResolve = finish;
        clearFramePorts();
        iframe.addEventListener("load", onLoad);
        iframe.src = encoded.proxyUrl;
      });
      if (!cancelled()) await waitForMainPort(2_000);
      if (!cancelled() && !mainPort) {
        navigationNotice.value =
          "Could not connect to this page. It may be blocked or unsupported.";
      }
    } finally {
      if (current === navigationId) {
        navigatingHistory = false;
        _loading.value = false;
      }
    }
  }

  const controller: BrowserSessionController = {
    id,
    url: readonly(_url),
    title: readonly(_title),
    loading: readonly(_loading),
    navigationNotice: readonly(navigationNotice),
    dialogs: readonly(_dialogs),
    pendingDialog: readonly(shallowRef<BrowserDialogEvent | null>(null)),
    lastHttpStatus: readonly(shallowRef<number | null>(null)),
    canGoBack,
    canGoForward,
    agentGrant: readonly(agentGrant),
    agentActivity: readonly(_agentActivity),

    attachIframe(el: HTMLIFrameElement | null) {
      iframeRef.value = el;
      if (el && iframeWaiters.size > 0) {
        const waiters = [...iframeWaiters];
        iframeWaiters.clear();
        for (const resolve of waiters) resolve(el);
      }
    },

    setAgentActivity(activity: BrowserAgentActivity | null) {
      _agentActivity.value = activity;
    },

    allowAgentControl() {
      if (!agentGrant.value)
        agentGrant.value = crypto.getRandomValues(new Uint32Array(4)).join("-");
    },

    takeOverControl() {
      if (!agentGrant.value) return;
      agentGrant.value = null;
      _agentActivity.value = null;
      _dialogs.value = [];
      cancelNavigation();
      for (const entry of pendingRpc.values()) {
        clearTimeout(entry.timer);
        entry.reject(new Error("Browser control revoked"));
      }
      pendingRpc.clear();
    },

    navigate(url: string): Promise<void> {
      return navigateInternal(url, true);
    },

    async goBack(): Promise<void> {
      if (historyIndex.value <= 0) return;
      historyIndex.value -= 1;
      const target = historyStack.value[historyIndex.value];
      if (target) {
        await navigateInternal(target, false);
      }
    },

    async goForward(): Promise<void> {
      if (historyIndex.value >= historyStack.value.length - 1) return;
      historyIndex.value += 1;
      const target = historyStack.value[historyIndex.value];
      if (target) {
        await navigateInternal(target, false);
      }
    },

    reload() {
      if (!_url.value) return;
      void navigateInternal(_url.value, false).catch((err) => {
        navigationNotice.value = err instanceof Error ? err.message : String(err);
      });
    },

    stop() {
      cancelNavigation();
      try {
        iframeRef.value?.contentWindow?.stop();
      } catch {
        // Cross-origin iframe stop() may be blocked; cancelling loading state is sufficient.
      }
    },

    async eval<T = unknown>(code: string, opts: EvalOptions = {}): Promise<EvalResult<T>> {
      const timeoutMs = opts.timeoutMs ?? 15_000;
      const data =
        opts.frameId && opts.frameId !== "main"
          ? await sendRpc(
              { type: "__proxy_invoke_frame", code, args: opts.args },
              timeoutMs,
              opts.frameId,
            )
          : opts.args !== undefined
            ? await sendRpc({ type: "__proxy_invoke_frame", code, args: opts.args }, timeoutMs)
            : await sendRpc({ type: "__proxy_eval", code }, timeoutMs);
      return {
        ok: Boolean(data.ok),
        value: data.value as T | undefined,
        error: data.error as EvalResult<T>["error"],
      };
    },

    async ensureModule(moduleId: string, bundleCode: string): Promise<void> {
      const port = mainPort;
      if (port && !pendingPortRegistrations.has("main") && installedModules.has(moduleId)) return;
      const data = await sendRpc({ type: "__proxy_ensure_module", moduleId, bundleCode }, 15_000);
      if (!data.ok) {
        const err = data.error as { message?: string } | undefined;
        throw new Error(err?.message ?? `Failed to load client module: ${moduleId}`);
      }
      if (port && port === mainPort) installedModules.add(moduleId);
    },

    async screenshot(options: BrowserScreenshotOptions = {}): Promise<BrowserScreenshotResult> {
      const res = await controller.eval<BrowserScreenshotResult | null>(
        `return __harnessModule("browser-screenshot")?.captureScreenshot(__args[0]) ?? null;`,
        { args: [options], timeoutMs: 20_000, activity: "Taking screenshot" },
      );
      if (!res.ok || !res.value) {
        throw new Error(
          res.error?.message ?? "Browser screenshot module is not loaded in this session.",
        );
      }
      return res.value;
    },

    async handleDialog(accept: boolean, promptText?: string): Promise<BrowserDialogEvent | null> {
      const policy = { confirm: accept, prompt: accept ? (promptText ?? "") : null };
      const res = await controller.eval(
        `window.__HARNESS_DIALOG_POLICY__ = ${JSON.stringify(policy)};`,
        { activity: "Arming dialog policy" },
      );
      if (!res.ok) {
        throw new Error(res.error?.message ?? "Failed to arm dialog policy");
      }
      return null;
    },

    async uploadFiles(): Promise<number> {
      throw new Error(
        "uploadFiles from local filesystem paths is only supported on server-side browser sessions.",
      );
    },

    async getConsoleLogs(options?: {
      readonly level?: "all" | "errors" | "network";
      readonly limit?: number;
    }): Promise<readonly BrowserConsoleEntry[]> {
      const level = options?.level ?? "all";
      const limit = Math.max(1, Math.min(options?.limit ?? 50, 200));
      const res = await controller.eval<readonly BrowserConsoleEntry[]>(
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
    },

    consumeOpenedSessions(): readonly string[] {
      return [];
    },
  };

  uiBrowser.useSession(controller);

  onScopeDispose(() => {
    disposed = true;
    if (typeof window !== "undefined") {
      window.removeEventListener("message", onMessage);
    }
    cancelNavigation();
    for (const entry of pendingRpc.values()) {
      clearTimeout(entry.timer);
      entry.reject(new Error("Browser session disposed"));
    }
    pendingRpc.clear();
    clearFramePorts();
  });

  return controller;
}
