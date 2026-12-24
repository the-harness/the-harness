import crypto from "node:crypto";
import { BrowserCookieService } from "@harness/browser-cookie";
import { createRequire } from "node:module";
import {
  BrowserSession,
  BrowserSessionManager,
  type BrowserDialogEvent,
  type BrowserScreenshotOptions,
  type BrowserScreenshotResult,
  type EvalOptions,
  type EvalResult,
} from "@harness/browser";
import { inject, optionalInject, type Scope } from "@harness/di";
import { pushStream } from "@harness/stream";
import type { Browser, BrowserContext, CDPSession, Frame, Page } from "@playwright/test";
import { onScopeDispose, readonly, ref, shallowRef, watch, type Ref } from "reactivity";
import type {
  BrowserCdpInputEvent,
  BrowserCdpScreencastFrame,
  BrowserCdpTabState,
} from "./contract.ts";

const require = createRequire(import.meta.url);

export interface BrowserCdpConfig {
  readonly headless?: boolean;
  readonly executablePath?: string;
  readonly userDataDir?: string;
  readonly viewport?: { readonly width: number; readonly height: number };
  readonly deviceScaleFactor?: number;
}

export abstract class BrowserCdpConfigToken implements BrowserCdpConfig {
  abstract readonly headless?: boolean;
  abstract readonly executablePath?: string;
  abstract readonly userDataDir?: string;
  abstract readonly viewport?: { readonly width: number; readonly height: number };
  abstract readonly deviceScaleFactor?: number;
}

function normalizeUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) throw new Error("URL cannot be empty");
  const withScheme = /^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(trimmed) ? trimmed : `https://${trimmed}`;
  const parsed = new URL(withScheme);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Unsupported protocol: ${parsed.protocol}`);
  }
  return parsed.href;
}

function resolveFrameByPath(page: Page, frameId?: string): Frame {
  const main = page.mainFrame();
  if (!frameId || frameId === "main") return main;
  const parts = frameId.split(":").filter(Boolean);
  let cur: Frame = main;
  for (const part of parts) {
    const m = /^f(\d+)$/.exec(part);
    if (!m) throw new Error(`Invalid frame path: ${frameId}`);
    const idx = Number(m[1]) - 1;
    const child = cur.childFrames()[idx];
    if (!child) throw new Error(`Frame not found for path '${frameId}'`);
    cur = child;
  }
  return cur;
}

export class CdpBrowserSession extends BrowserSession {
  private readonly onStateChange: () => void;

  private readonly _url = ref("about:blank");
  private readonly _title = ref("");
  private readonly _loading = ref(false);
  private readonly _dialogs = shallowRef<readonly BrowserDialogEvent[]>([]);
  private readonly _canGoBack = ref(false);
  private readonly _canGoForward = ref(false);

  readonly url: Readonly<Ref<string>> = readonly(this._url);
  readonly title: Readonly<Ref<string>> = readonly(this._title);
  readonly loading: Readonly<Ref<boolean>> = readonly(this._loading);
  readonly dialogs: Readonly<Ref<readonly BrowserDialogEvent[]>> = readonly(this._dialogs);
  readonly canGoBack: Readonly<Ref<boolean>> = readonly(this._canGoBack);
  readonly canGoForward: Readonly<Ref<boolean>> = readonly(this._canGoForward);

  private readonly loadedModules = new Set<string>();
  private readonly frameSubscribers = new Set<(frame: BrowserCdpScreencastFrame) => void>();
  private screencastActive = false;
  private viewportWidth = 1280;
  private viewportHeight = 800;
  private deviceScaleFactor: number;
  private hiResCaptureInFlight = false;
  private pendingForcedHiRes = false;
  private lastHiResCaptureEndAt = 0;
  private disposed = false;

  constructor(
    readonly id: string,
    private readonly page: Page,
    private readonly cdp: CDPSession,
    viewport: { readonly width: number; readonly height: number },
    deviceScaleFactor: number,
    onStateChange: () => void,
  ) {
    super();
    this.viewportWidth = viewport.width;
    this.viewportHeight = viewport.height;
    this.deviceScaleFactor = deviceScaleFactor;
    this.onStateChange = onStateChange;

    this.page.on("framenavigated", (frame) => {
      if (frame !== this.page.mainFrame()) return;
      this.loadedModules.clear();
      this._url.value = frame.url();
      void this.syncTitleAndHistory();
      this.onStateChange();
    });
    this.page.on("domcontentloaded", () => {
      void this.syncTitleAndHistory();
      this.onStateChange();
    });
    this.page.on("load", () => {
      this._loading.value = false;
      void this.syncTitleAndHistory();
      this.onStateChange();
      if (this.frameSubscribers.size > 0) {
        this.scheduleHiResFrame(true);
      }
    });
    this.page.on("dialog", (dialog) => {
      const type = dialog.type();
      const mappedType: BrowserDialogEvent["type"] =
        type === "confirm" || type === "prompt" ? type : "alert";
      const event: BrowserDialogEvent = {
        type: mappedType,
        message: dialog.message(),
        defaultValue: dialog.defaultValue() || undefined,
        result: mappedType === "confirm" ? false : mappedType === "prompt" ? "" : undefined,
        timestamp: Date.now(),
      };
      this._dialogs.value = [event, ...this._dialogs.value].slice(0, 50);
      void dialog.dismiss().catch(() => {});
    });

    this.cdp.on("Page.screencastFrame", (ev) => {
      void this.cdp.send("Page.screencastFrameAck", { sessionId: ev.sessionId }).catch(() => {});
      if (this.frameSubscribers.size === 0 || this.disposed) return;
      if (this.deviceScaleFactor > 1) {
        // Chromium's Page.screencastFrame downscales to 1x CSS pixels; capture a coalesced
        // Retina screenshot on repaint so text stays crisp at the frontend's DPR.
        this.scheduleHiResFrame();
        return;
      }
      this.broadcastFrame({
        sessionId: this.id,
        mimeType: "image/png",
        data: ev.data,
        width: ev.metadata.deviceWidth || this.viewportWidth,
        height: ev.metadata.deviceHeight || this.viewportHeight,
        timestamp: Date.now(),
      });
    });
  }

  private broadcastFrame(frame: BrowserCdpScreencastFrame): void {
    for (const listener of this.frameSubscribers) {
      listener(frame);
    }
  }

  private scheduleHiResFrame(force = false): void {
    if (this.hiResCaptureInFlight) {
      if (force) this.pendingForcedHiRes = true;
      return;
    }
    // Page.captureScreenshot itself triggers a Page.screencastFrame shortly after resolving;
    // skip screencast triggers within the cooldown window to avoid a self-triggering capture loop.
    if (!force && Date.now() - this.lastHiResCaptureEndAt < 150) return;
    this.hiResCaptureInFlight = true;
    this.pendingForcedHiRes = false;
    void (async () => {
      try {
        if (this.disposed || this.frameSubscribers.size === 0 || this.page.isClosed()) return;
        const res = (await this.cdp.send("Page.captureScreenshot", {
          format: "png",
        })) as { data: string };
        if (this.disposed || this.frameSubscribers.size === 0) return;
        this.broadcastFrame({
          sessionId: this.id,
          mimeType: "image/png",
          data: res.data,
          width: this.viewportWidth,
          height: this.viewportHeight,
          timestamp: Date.now(),
        });
      } catch {
        // Ignore transient errors during navigation or close.
      } finally {
        this.lastHiResCaptureEndAt = Date.now();
        this.hiResCaptureInFlight = false;
        if (this.pendingForcedHiRes && !this.disposed && this.frameSubscribers.size > 0) {
          this.scheduleHiResFrame(true);
        }
      }
    })();
  }

  private async syncTitleAndHistory(): Promise<void> {
    if (this.disposed || this.page.isClosed()) return;
    try {
      this._url.value = this.page.url();
      this._title.value = await this.page.title();
      const history = (await this.cdp.send("Page.getNavigationHistory")) as {
        currentIndex: number;
        entries: unknown[];
      };
      this._canGoBack.value = history.currentIndex > 0;
      this._canGoForward.value = history.currentIndex < history.entries.length - 1;
    } catch {
      // Ignore transient errors while the frame is navigating or closing.
    }
  }

  toTabState(): BrowserCdpTabState {
    return {
      id: this.id,
      url: this._url.value,
      title: this._title.value,
      loading: this._loading.value,
      canGoBack: this._canGoBack.value,
      canGoForward: this._canGoForward.value,
    };
  }

  async navigate(rawUrl: string): Promise<void> {
    const targetUrl = normalizeUrl(rawUrl);
    this._loading.value = true;
    this.onStateChange();
    try {
      await this.page.goto(targetUrl, { waitUntil: "domcontentloaded", timeout: 30_000 });
      this.loadedModules.clear();
      await this.syncTitleAndHistory();
      if (this.frameSubscribers.size > 0) {
        this.scheduleHiResFrame(true);
      }
    } finally {
      this._loading.value = false;
      this.onStateChange();
    }
  }

  reload(): void {
    this._loading.value = true;
    this.onStateChange();
    void this.page
      .reload({ waitUntil: "domcontentloaded", timeout: 30_000 })
      .catch(() => {})
      .finally(async () => {
        this.loadedModules.clear();
        this._loading.value = false;
        await this.syncTitleAndHistory();
        this.onStateChange();
      });
  }

  async goBack(): Promise<void> {
    if (!this._canGoBack.value) return;
    await this.page.goBack({ waitUntil: "domcontentloaded", timeout: 15_000 }).catch(() => {});
    await this.syncTitleAndHistory();
    this.onStateChange();
  }

  async goForward(): Promise<void> {
    if (!this._canGoForward.value) return;
    await this.page.goForward({ waitUntil: "domcontentloaded", timeout: 15_000 }).catch(() => {});
    await this.syncTitleAndHistory();
    this.onStateChange();
  }

  async eval<T = unknown>(code: string, options: EvalOptions = {}): Promise<EvalResult<T>> {
    const timeoutMs = options.timeoutMs ?? 10_000;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const frame = resolveFrameByPath(this.page, options.frameId);
      const run =
        options.args !== undefined
          ? frame.evaluate(
              ({ fnCode, args }) => new Function("__args", fnCode)(args),
              { fnCode: code, args: [...options.args] },
            )
          : frame.evaluate((expr) => {
              try {
                return (0, eval)(expr);
              } catch {
                return new Function(expr)();
              }
            }, code);

      const value = await Promise.race([
        run,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            void this.cdp.send("Runtime.terminateExecution").catch(() => {});
            reject(new Error(`Browser session RPC timed out after ${timeoutMs}ms`));
          }, timeoutMs);
        }),
      ]);
      return { ok: true, value: value as T };
    } catch (err) {
      const e = err as Error | undefined;
      return {
        ok: false,
        error: {
          name: e?.name || "Error",
          message: e?.message || String(err),
          stack: e?.stack,
        },
      };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async ensureModule(moduleId: string, bundleCode: string): Promise<void> {
    if (this.loadedModules.has(moduleId)) return;
    await this.page.evaluate((code) => {
      const g = globalThis as Record<string, unknown>;
      if (!g.__harnessProxyRuntime) {
        const modules = new Map<string, unknown>();
        g.__harnessProxyRuntime = {
          registerModule: (id: string, api: unknown) => modules.set(id, api),
        };
        g.__harnessModule = (id: string) => modules.get(id);
      }
      new Function(code)();
    }, bundleCode);
    this.loadedModules.add(moduleId);
  }

  async screenshot(options: BrowserScreenshotOptions = {}): Promise<BrowserScreenshotResult> {
    const format = options.format ?? "jpeg";
    const quality =
      format === "jpeg" ? Math.max(1, Math.min(100, Math.round((options.quality ?? 0.8) * 100))) : undefined;
    const buf = await this.page.screenshot({
      type: format,
      quality,
      fullPage: options.fullPage ?? false,
    });
    const vp = this.page.viewportSize() ?? { width: this.viewportWidth, height: this.viewportHeight };
    const title = await this.page.title().catch(() => this._title.value);
    return {
      mimeType: format === "png" ? "image/png" : "image/jpeg",
      data: buf.toString("base64"),
      width: vp.width,
      height: vp.height,
      url: this.page.url(),
      title,
    };
  }

  async dispatchInput(event: BrowserCdpInputEvent): Promise<void> {
    if (this.disposed || this.page.isClosed()) return;
    switch (event.type) {
      case "mouse": {
        const cdpType =
          event.action === "down"
            ? "mousePressed"
            : event.action === "up"
              ? "mouseReleased"
              : "mouseMoved";
        await this.cdp.send("Input.dispatchMouseEvent", {
          type: cdpType,
          x: event.x,
          y: event.y,
          button: event.button ?? "none",
          clickCount: event.clickCount ?? 1,
          buttons: event.buttons ?? 0,
        });
        break;
      }
      case "wheel":
        await this.cdp.send("Input.dispatchMouseEvent", {
          type: "mouseWheel",
          x: event.x,
          y: event.y,
          deltaX: event.deltaX,
          deltaY: event.deltaY,
        });
        break;
      case "key": {
        const cdpType =
          event.action === "up" ? "keyUp" : event.action === "char" ? "char" : "rawKeyDown";
        await this.cdp.send("Input.dispatchKeyEvent", {
          type: cdpType,
          key: event.key,
          code: event.code,
          text: event.text,
          modifiers: event.modifiers ?? 0,
        });
        break;
      }
      case "text":
        await this.cdp.send("Input.insertText", { text: event.text });
        break;
      case "resize": {
        const nextDpr = event.deviceScaleFactor ?? this.deviceScaleFactor;
        if (
          this.viewportWidth === event.width &&
          this.viewportHeight === event.height &&
          this.deviceScaleFactor === nextDpr
        ) {
          break;
        }
        await this.setViewport(event.width, event.height, nextDpr);
        break;
      }
    }
  }

  async setViewport(width: number, height: number, deviceScaleFactor?: number): Promise<void> {
    const nextDpr = deviceScaleFactor ?? this.deviceScaleFactor;
    if (
      this.viewportWidth === width &&
      this.viewportHeight === height &&
      this.deviceScaleFactor === nextDpr
    ) {
      return;
    }
    this.viewportWidth = width;
    this.viewportHeight = height;
    this.deviceScaleFactor = nextDpr;
    await this.cdp
      .send("Emulation.setDeviceMetricsOverride", {
        width,
        height,
        deviceScaleFactor: nextDpr,
        mobile: false,
      })
      .catch(() => this.page.setViewportSize({ width, height }));
    if (this.screencastActive) {
      await this.restartScreencast();
    }
    if (this.frameSubscribers.size > 0) {
      this.scheduleHiResFrame();
    }
  }

  private async startScreencastIfNeeded(): Promise<void> {
    if (this.screencastActive || this.disposed) return;
    this.screencastActive = true;
    await this.cdp
      .send("Page.startScreencast", {
        format: "png",
        maxWidth: Math.round(this.viewportWidth * this.deviceScaleFactor),
        maxHeight: Math.round(this.viewportHeight * this.deviceScaleFactor),
        everyNthFrame: 1,
      })
      .catch(() => {
        this.screencastActive = false;
      });
  }

  private async restartScreencast(): Promise<void> {
    await this.cdp.send("Page.stopScreencast").catch(() => {});
    this.screencastActive = false;
    if (this.frameSubscribers.size > 0) {
      await this.startScreencastIfNeeded();
    }
  }

  private async stopScreencastIfIdle(): Promise<void> {
    if (!this.screencastActive || this.frameSubscribers.size > 0) return;
    this.screencastActive = false;
    await this.cdp.send("Page.stopScreencast").catch(() => {});
  }

  subscribeFrames(signal?: AbortSignal): AsyncIterable<BrowserCdpScreencastFrame> {
    return pushStream<BrowserCdpScreencastFrame>(async (push) => {
      const listener = (frame: BrowserCdpScreencastFrame) => push(frame);
      this.frameSubscribers.add(listener);
      await this.startScreencastIfNeeded();

      // Emit an immediate frame so static pages render right away before the next repaint.
      try {
        const shot = await this.screenshot({ format: "png" });
        if (!signal?.aborted) {
          push({
            sessionId: this.id,
            mimeType: "image/png",
            data: shot.data,
            width: shot.width,
            height: shot.height,
            timestamp: Date.now(),
          });
        }
      } catch {}

      await new Promise<void>((resolve) => {
        if (!signal || signal.aborted) {
          resolve();
          return;
        }
        signal.addEventListener("abort", () => resolve(), { once: true });
      });

      this.frameSubscribers.delete(listener);
      await this.stopScreencastIfIdle();
    });
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    this.frameSubscribers.clear();
    await this.stopScreencastIfIdle();
    await this.cdp.detach().catch(() => {});
    if (!this.page.isClosed()) {
      await this.page.close().catch(() => {});
    }
  }
}

export class BrowserCdpService {
  private readonly sessionManager = inject(BrowserSessionManager);
  private readonly config = optionalInject(BrowserCdpConfigToken);
  private readonly cookieService = optionalInject(BrowserCookieService);

  private readonly _sessions = new Map<string, CdpBrowserSession>();
  readonly sessions: ReadonlyMap<string, CdpBrowserSession> = this._sessions;
  private readonly tabListeners = new Set<(tabs: readonly BrowserCdpTabState[]) => void>();

  private contextPromise: Promise<{ readonly browser: Browser | null; readonly context: BrowserContext }> | null =
    null;

  constructor() {
    watch(
      () => this.cookieService?.stats.value,
      () => {
        if (!this.contextPromise) return;
        void this.contextPromise.then(({ context }) => this.syncCookiesToContext(context));
      },
    );

    onScopeDispose(() => {
      const all = [...this._sessions.values()];
      this._sessions.clear();
      for (const s of all) {
        void s.dispose();
      }
      if (this.contextPromise) {
        const p = this.contextPromise;
        this.contextPromise = null;
        void p.then(async ({ browser, context }) => {
          if (browser) {
            await browser.close().catch(() => {});
          } else {
            await context.close().catch(() => {});
          }
        });
      }
    });
  }

  private getViewport(): { readonly width: number; readonly height: number } {
    return this.config?.viewport ?? { width: 1280, height: 800 };
  }

  private getDeviceScaleFactor(): number {
    return this.config?.deviceScaleFactor ?? 2;
  }

  private async syncCookiesToContext(context: BrowserContext): Promise<void> {
    if (!this.cookieService) return;
    const records = this.cookieService.listCookies();
    if (records.length === 0) return;
    const pwCookies = records.map((c) => ({
      name: c.name,
      value: c.value,
      domain: c.hostOnly ? c.domain : `.${c.domain}`,
      path: c.path || "/",
      expires: c.expiresAt !== null ? Math.floor(c.expiresAt / 1000) : -1,
      httpOnly: c.httpOnly,
      secure: c.secure,
      sameSite: c.sameSite,
    }));
    await context.addCookies(pwCookies).catch(async () => {
      // Fall back per-cookie if any single malformed/restricted entry rejects the batch.
      for (const item of pwCookies) {
        await context.addCookies([item]).catch(() => {});
      }
    });
  }

  private async ensureBrowserContext(): Promise<BrowserContext> {
    if (!this.contextPromise) {
      this.contextPromise = (async () => {
        const { chromium } = require("@playwright/test") as typeof import("@playwright/test");
        const headless = this.config?.headless ?? true;
        const viewport = this.getViewport();
        const deviceScaleFactor = this.getDeviceScaleFactor();
        const executablePath = this.config?.executablePath;

        let browser: Browser | null = null;
        let context: BrowserContext;
        if (this.config?.userDataDir) {
          context = await chromium.launchPersistentContext(this.config.userDataDir, {
            headless,
            viewport,
            deviceScaleFactor,
            ...(executablePath ? { executablePath } : {}),
          });
        } else {
          browser = await chromium.launch({
            headless,
            ...(executablePath ? { executablePath } : {}),
          });
          context = await browser.newContext({
            viewport,
            deviceScaleFactor,
          });
        }
        await this.syncCookiesToContext(context);
        return { browser, context };
      })().catch((err) => {
        this.contextPromise = null;
        throw err;
      });
    }
    const { context } = await this.contextPromise;
    return context;
  }

  private notifyTabListeners(): void {
    const snapshot = this.listTabs();
    for (const listener of this.tabListeners) {
      listener(snapshot);
    }
  }

  listTabs(): BrowserCdpTabState[] {
    return [...this._sessions.values()].map((s) => s.toTabState());
  }

  getSession(sessionId: string): CdpBrowserSession | undefined {
    return this._sessions.get(sessionId);
  }

  async openTab(
    initialUrl?: string,
    requestedId?: string,
    options?: {
      readonly width?: number;
      readonly height?: number;
      readonly deviceScaleFactor?: number;
    },
  ): Promise<CdpBrowserSession> {
    const id = requestedId ?? crypto.randomUUID();
    const existing = this._sessions.get(id);
    if (existing) {
      if (options?.width && options?.height) {
        await existing.setViewport(options.width, options.height, options.deviceScaleFactor);
      }
      if (initialUrl) await existing.navigate(initialUrl);
      return existing;
    }

    const context = await this.ensureBrowserContext();
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    const vp =
      options?.width && options?.height
        ? { width: options.width, height: options.height }
        : this.getViewport();
    const dpr = options?.deviceScaleFactor ?? this.getDeviceScaleFactor();
    if (options?.width && options?.height) {
      await cdp
        .send("Emulation.setDeviceMetricsOverride", {
          width: vp.width,
          height: vp.height,
          deviceScaleFactor: dpr,
          mobile: false,
        })
        .catch(() => page.setViewportSize(vp));
    }
    const session = new CdpBrowserSession(
      id,
      page,
      cdp,
      vp,
      dpr,
      () => this.notifyTabListeners(),
    );
    this._sessions.set(id, session);

    const scope = this.sessionManager.createSession(session, { id });
    scope.onDispose(() => {
      if (this._sessions.get(id) === session) {
        this._sessions.delete(id);
        void session.dispose();
        this.notifyTabListeners();
      }
    });

    if (initialUrl) {
      await session.navigate(initialUrl);
    } else {
      this.notifyTabListeners();
    }
    return session;
  }

  async closeTab(sessionId: string): Promise<void> {
    const session = this._sessions.get(sessionId);
    if (!session) return;
    this._sessions.delete(sessionId);
    this.sessionManager.closeSession(sessionId);
    await session.dispose();
    this.notifyTabListeners();
  }

  async ensureSession(id?: string): Promise<Scope> {
    if (id) {
      const existing = this.sessionManager.getScope(id);
      if (existing && !existing.isDisposed) {
        return existing;
      }
    }
    const session = await this.openTab(undefined, id);
    const scope = this.sessionManager.getScope(session.id);
    if (!scope) {
      throw new Error(`Failed to locate session scope for '${session.id}'`);
    }
    return scope;
  }

  subscribeTabs(signal?: AbortSignal): AsyncIterable<readonly BrowserCdpTabState[]> {
    return pushStream<readonly BrowserCdpTabState[]>(async (push) => {
      const listener = (tabs: readonly BrowserCdpTabState[]) => push(tabs);
      this.tabListeners.add(listener);
      push(this.listTabs());
      await new Promise<void>((resolve) => {
        if (!signal || signal.aborted) {
          resolve();
          return;
        }
        signal.addEventListener("abort", () => resolve(), { once: true });
      });
      this.tabListeners.delete(listener);
    });
  }
}
