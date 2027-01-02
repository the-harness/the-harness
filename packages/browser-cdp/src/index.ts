import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { BrowserCookieService } from "@harness/browser-cookie";
import {
  BrowserSession,
  BrowserSessionManager,
  type BrowserConsoleEntry,
  type BrowserDialogEvent,
  type BrowserScreenshotOptions,
  type BrowserScreenshotResult,
  type EvalOptions,
  type EvalResult,
} from "@harness/browser";
import { inject, optionalInject, type Scope } from "@harness/di";
import { pushStream } from "@harness/stream";
import type { Browser, BrowserContext, CDPSession, Dialog, Frame, Page } from "@playwright/test";
import { onScopeDispose, readonly, ref, shallowRef, watch, type Ref } from "reactivity";
import type {
  BrowserCdpInputEvent,
  BrowserCdpScreencastFrame,
  BrowserCdpTabState,
} from "./contract.ts";

const require = createRequire(import.meta.url);
const execFileAsync = promisify(execFile);

const ISOLATED_WORLD_NAME = "harness-ax";
const STALE_WORLD_RE =
  /Cannot find context|context with specified id|Execution context was destroyed|Inspected target navigated/i;
const DEV_HOST_RE = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\]|.+\.localhost|.+\.test)$/i;
const MAX_CONSOLE_LOGS = 300;
const DEFAULT_SCREENSHOT_MAX_WIDTH = 1024;
const MAX_FULL_PAGE_HEIGHT = 12_000;
const MAX_SPILLED_SCREENSHOTS = 20;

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

function isDevHost(rawUrl: string): boolean {
  try {
    return DEV_HOST_RE.test(new URL(rawUrl).hostname);
  } catch {
    return false;
  }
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

function describeValueType(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

function mapDialogType(type: string): BrowserDialogEvent["type"] {
  if (type === "confirm" || type === "prompt" || type === "beforeunload") return type;
  return "alert";
}

function readImageDimensions(buf: Buffer): { width: number; height: number } | null {
  if (
    buf.length >= 24 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47
  ) {
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }
  if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < buf.length) {
      if (buf[offset] !== 0xff) {
        offset++;
        continue;
      }
      const marker = buf[offset + 1]!;
      offset += 2;
      if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        continue;
      }
      if (offset + 2 > buf.length) break;
      const segLen = buf.readUInt16BE(offset);
      if (
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf)
      ) {
        if (offset + 7 <= buf.length) {
          return { width: buf.readUInt16BE(offset + 5), height: buf.readUInt16BE(offset + 3) };
        }
        break;
      }
      if (segLen < 2) break;
      offset += segLen;
    }
  }
  return null;
}

export class CdpBrowserSession extends BrowserSession {
  private readonly onStateChange: () => void;
  private readonly onPopup?: (openerId: string, popupPage: Page) => void;

  private readonly _url = ref("about:blank");
  private readonly _title = ref("");
  private readonly _loading = ref(false);
  private readonly _dialogs = shallowRef<readonly BrowserDialogEvent[]>([]);
  private readonly _pendingDialog = shallowRef<BrowserDialogEvent | null>(null);
  private readonly _lastHttpStatus = ref<number | null>(null);
  private readonly _canGoBack = ref(false);
  private readonly _canGoForward = ref(false);

  readonly url: Readonly<Ref<string>> = readonly(this._url);
  readonly title: Readonly<Ref<string>> = readonly(this._title);
  readonly loading: Readonly<Ref<boolean>> = readonly(this._loading);
  readonly dialogs: Readonly<Ref<readonly BrowserDialogEvent[]>> = readonly(this._dialogs);
  readonly pendingDialog: Readonly<Ref<BrowserDialogEvent | null>> = readonly(this._pendingDialog);
  readonly lastHttpStatus: Readonly<Ref<number | null>> = readonly(this._lastHttpStatus);
  readonly canGoBack: Readonly<Ref<boolean>> = readonly(this._canGoBack);
  readonly canGoForward: Readonly<Ref<boolean>> = readonly(this._canGoForward);

  private readonly loadedModules = new Set<string>();
  private readonly isolatedWorlds = new Map<string, number>();
  private mainFrameId: string | null = null;
  private isolatedWorldDisabled = false;

  private activeDialog: Dialog | null = null;
  private nextDialogPolicy: { readonly accept: boolean; readonly promptText?: string } | null = null;
  private readonly pendingDialogWaiters = new Set<() => void>();

  private readonly consoleLogs: BrowserConsoleEntry[] = [];
  private consoleCaptureEnabled = false;
  private readonly openedSessionIds: string[] = [];
  private readonly spilledScreenshotPaths: string[] = [];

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
    onPopup?: (openerId: string, popupPage: Page) => void,
  ) {
    super();
    this.viewportWidth = viewport.width;
    this.viewportHeight = viewport.height;
    this.deviceScaleFactor = deviceScaleFactor;
    this.onStateChange = onStateChange;
    this.onPopup = onPopup;

    this._url.value = page.url() || "about:blank";
    if (isDevHost(this._url.value)) {
      this.enableConsoleCapture();
    }

    this.page.on("framenavigated", (frame) => {
      if (frame !== this.page.mainFrame()) return;
      this.loadedModules.clear();
      this.isolatedWorlds.clear();
      this.mainFrameId = null;
      this._url.value = frame.url();
      if (!this.consoleCaptureEnabled && isDevHost(this._url.value)) {
        this.enableConsoleCapture();
      }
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
    this.page.on("response", (response) => {
      const status = response.status();
      if (response.request().isNavigationRequest() && response.frame() === this.page.mainFrame()) {
        this._lastHttpStatus.value = status;
      }
      if (status >= 400) {
        this.pushConsoleLog(
          "network",
          `${status} ${response.request().resourceType()} ${response.url().slice(0, 300)}`,
        );
      }
    });
    this.page.on("requestfailed", (request) => {
      const errText = request.failure()?.errorText;
      if (errText && !/ABORTED/i.test(errText)) {
        this.pushConsoleLog("network", `failed: ${errText} ${request.url().slice(0, 300)}`);
      }
    });
    this.page.on("dialog", (dialog) => {
      const mappedType = mapDialogType(dialog.type());
      const defaultValue = dialog.defaultValue() || undefined;
      const timestamp = Date.now();
      if (this.nextDialogPolicy) {
        const policy = this.nextDialogPolicy;
        this.nextDialogPolicy = null;
        const result = policy.accept
          ? mappedType === "prompt"
            ? (policy.promptText ?? defaultValue ?? "")
            : true
          : false;
        this.recordDialogEvent({
          type: mappedType,
          message: dialog.message(),
          defaultValue,
          result,
          timestamp,
        });
        void (policy.accept ? dialog.accept(policy.promptText) : dialog.dismiss()).catch(() => {});
        return;
      }
      this.activeDialog = dialog;
      this._pendingDialog.value = {
        type: mappedType,
        message: dialog.message(),
        defaultValue,
        timestamp,
      };
      for (const wake of this.pendingDialogWaiters) wake();
      this.pendingDialogWaiters.clear();
    });
    this.page.on("popup", (popupPage) => {
      if (this.disposed) return;
      this.onPopup?.(this.id, popupPage);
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

  private recordDialogEvent(event: BrowserDialogEvent): void {
    this._dialogs.value = [event, ...this._dialogs.value].slice(0, 50);
  }

  private pushConsoleLog(level: string, text: string): void {
    this.consoleLogs.push({
      level,
      text: String(text).slice(0, 2000),
      timestamp: Date.now(),
    });
    if (this.consoleLogs.length > MAX_CONSOLE_LOGS) {
      this.consoleLogs.splice(0, this.consoleLogs.length - MAX_CONSOLE_LOGS);
    }
  }

  private enableConsoleCapture(): boolean {
    if (this.consoleCaptureEnabled) return false;
    this.consoleCaptureEnabled = true;
    this.page.on("console", (msg) => {
      const type = msg.type();
      const level = type === "warning" ? "warn" : type;
      this.pushConsoleLog(level, msg.text());
    });
    this.page.on("pageerror", (err) => {
      this.pushConsoleLog("error", err.stack || err.message || String(err));
    });
    return true;
  }

  private formatPendingDialogError(): string {
    const d = this._pendingDialog.value!;
    return `DIALOG_OPEN: A ${d.type} dialog is open ("${d.message}"). Handle it with dialog accept/dismiss before continuing.`;
  }

  private assertNoPendingDialog(): void {
    if (this._pendingDialog.value) {
      throw new Error(this.formatPendingDialogError());
    }
  }

  private async getMainFrameId(): Promise<string> {
    if (this.mainFrameId) return this.mainFrameId;
    const tree = (await this.cdp.send("Page.getFrameTree")) as {
      frameTree: { frame: { id: string } };
    };
    this.mainFrameId = tree.frameTree.frame.id;
    return this.mainFrameId;
  }

  private async getIsolatedContextId(frameId?: string): Promise<number> {
    const targetFrameId = frameId ?? (await this.getMainFrameId());
    const cached = this.isolatedWorlds.get(targetFrameId);
    if (cached !== undefined) return cached;
    const res = (await this.cdp.send("Page.createIsolatedWorld", {
      frameId: targetFrameId,
      worldName: ISOLATED_WORLD_NAME,
    })) as { executionContextId: number };
    this.isolatedWorlds.set(targetFrameId, res.executionContextId);
    return res.executionContextId;
  }

  private async inIsolatedWorld<T>(fn: (contextId: number) => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      const contextId = await this.getIsolatedContextId();
      try {
        return await fn(contextId);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (attempt > 0 || !STALE_WORLD_RE.test(msg)) throw err;
        this.isolatedWorlds.clear();
        this.loadedModules.clear();
        this.mainFrameId = null;
      }
    }
  }

  private async resolveRefObjectId(refId: string): Promise<string> {
    const expr = `globalThis.__harnessModule?.("browser-ax")?.getElementByRef?.(${JSON.stringify(refId)}) ?? null`;
    const runEval = async (contextId?: number): Promise<string | null> => {
      const res = (await this.cdp.send("Runtime.evaluate", {
        expression: expr,
        ...(contextId !== undefined ? { contextId } : {}),
        returnByValue: false,
      })) as {
        result: { objectId?: string; subtype?: string; type: string };
        exceptionDetails?: { text?: string };
      };
      if (res.exceptionDetails) {
        throw new Error(res.exceptionDetails.text ?? "Failed to resolve element ref.");
      }
      if (!res.result.objectId || res.result.subtype === "null" || res.result.type === "undefined") {
        return null;
      }
      return res.result.objectId;
    };

    const objectId = this.isolatedWorldDisabled
      ? await runEval()
      : await this.inIsolatedWorld((ctx) => runEval(ctx));

    if (!objectId) {
      throw new Error(`STALE_REF: Element ref "${refId}" was not found.`);
    }
    return objectId;
  }

  recordOpenedSession(sessionId: string): void {
    this.openedSessionIds.push(sessionId);
  }

  consumeOpenedSessions(): readonly string[] {
    if (this.openedSessionIds.length === 0) return [];
    return this.openedSessionIds.splice(0, this.openedSessionIds.length);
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

  private trackSpilledScreenshot(filePath: string): void {
    this.spilledScreenshotPaths.push(filePath);
    while (this.spilledScreenshotPaths.length > MAX_SPILLED_SCREENSHOTS) {
      const oldest = this.spilledScreenshotPaths.shift();
      if (oldest) void fs.unlink(oldest).catch(() => {});
    }
  }

  private async raceWithPendingDialog<T>(
    navPromise: Promise<T>,
  ): Promise<{ readonly preemptedByDialog: boolean; readonly value?: T }> {
    let onDialog: (() => void) | undefined;
    const dialogPromise = new Promise<{ readonly preemptedByDialog: true }>((resolve) => {
      if (this._pendingDialog.value) {
        resolve({ preemptedByDialog: true });
        return;
      }
      onDialog = () => resolve({ preemptedByDialog: true });
      this.pendingDialogWaiters.add(onDialog);
    });
    const settledNav = navPromise.then((value) => ({
      preemptedByDialog: false as const,
      value,
    }));
    try {
      const outcome = await Promise.race([settledNav, dialogPromise]);
      if (outcome.preemptedByDialog) {
        void navPromise.catch(() => {});
      }
      return outcome;
    } finally {
      if (onDialog) {
        this.pendingDialogWaiters.delete(onDialog);
      }
    }
  }

  async navigate(rawUrl: string): Promise<void> {
    this.assertNoPendingDialog();
    const targetUrl = normalizeUrl(rawUrl);
    this._loading.value = true;
    this._lastHttpStatus.value = null;
    this.onStateChange();
    try {
      const outcome = await this.raceWithPendingDialog(
        this.page.goto(targetUrl, {
          waitUntil: "domcontentloaded",
          timeout: 30_000,
        }),
      );
      this.loadedModules.clear();
      this.isolatedWorlds.clear();
      this.mainFrameId = null;
      if (outcome.preemptedByDialog) {
        this._url.value = this.page.url() || targetUrl;
        return;
      }
      if (outcome.value) {
        this._lastHttpStatus.value = outcome.value.status();
      }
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
    if (this._pendingDialog.value) return;
    this._loading.value = true;
    this._lastHttpStatus.value = null;
    this.onStateChange();
    void this.page
      .reload({ waitUntil: "domcontentloaded", timeout: 30_000 })
      .then((response) => {
        if (response) {
          this._lastHttpStatus.value = response.status();
        }
      })
      .catch(() => {})
      .finally(async () => {
        this.loadedModules.clear();
        this.isolatedWorlds.clear();
        this.mainFrameId = null;
        this._loading.value = false;
        await this.syncTitleAndHistory();
        this.onStateChange();
      });
  }

  async goBack(): Promise<void> {
    this.assertNoPendingDialog();
    if (!this._canGoBack.value) return;
    const outcome = await this.raceWithPendingDialog(
      this.page.goBack({ waitUntil: "domcontentloaded", timeout: 15_000 }).catch(() => null),
    );
    this.loadedModules.clear();
    this.isolatedWorlds.clear();
    this.mainFrameId = null;
    if (outcome.preemptedByDialog) {
      this._url.value = this.page.url();
      this.onStateChange();
      return;
    }
    if (outcome.value) {
      this._lastHttpStatus.value = outcome.value.status();
    }
    await this.syncTitleAndHistory();
    this.onStateChange();
  }

  async goForward(): Promise<void> {
    this.assertNoPendingDialog();
    if (!this._canGoForward.value) return;
    const outcome = await this.raceWithPendingDialog(
      this.page.goForward({ waitUntil: "domcontentloaded", timeout: 15_000 }).catch(() => null),
    );
    this.loadedModules.clear();
    this.isolatedWorlds.clear();
    this.mainFrameId = null;
    if (outcome.preemptedByDialog) {
      this._url.value = this.page.url();
      this.onStateChange();
      return;
    }
    if (outcome.value) {
      this._lastHttpStatus.value = outcome.value.status();
    }
    await this.syncTitleAndHistory();
    this.onStateChange();
  }

  async handleDialog(accept: boolean, promptText?: string): Promise<BrowserDialogEvent | null> {
    if (this.activeDialog && this._pendingDialog.value) {
      const dialog = this.activeDialog;
      const info = this._pendingDialog.value;
      this.activeDialog = null;
      this._pendingDialog.value = null;
      if (accept) {
        await dialog.accept(promptText);
      } else {
        await dialog.dismiss();
      }
      const handled: BrowserDialogEvent = {
        type: info.type,
        message: info.message,
        defaultValue: info.defaultValue,
        result: accept
          ? info.type === "prompt"
            ? (promptText ?? info.defaultValue ?? "")
            : true
          : false,
        timestamp: Date.now(),
      };
      this.recordDialogEvent(handled);
      return handled;
    }
    this.nextDialogPolicy = { accept, promptText };
    return null;
  }

  async uploadFiles(
    paths: readonly string[],
    target?: { readonly ref?: string; readonly selector?: string },
  ): Promise<number> {
    this.assertNoPendingDialog();
    const files = [...paths];
    if (files.length === 0) {
      throw new Error("BAD_ARGS: At least one file path is required.");
    }

    if (target?.ref) {
      const objectId = await this.resolveRefObjectId(target.ref);
      try {
        const [{ node }, isInputRes] = await Promise.all([
          this.cdp.send("DOM.describeNode", { objectId }) as Promise<{
            node: { backendNodeId: number };
          }>,
          this.cdp.send("Runtime.callFunctionOn", {
            objectId,
            functionDeclaration: 'function() { return this.tagName === "INPUT" && this.type === "file"; }',
            returnByValue: true,
          }) as Promise<{ result: { value?: boolean } }>,
        ]);

        if (isInputRes.result.value) {
          await this.cdp.send("DOM.setFileInputFiles", {
            files,
            backendNodeId: node.backendNodeId,
          });
          return files.length;
        }

        await this.cdp.send("Page.setInterceptFileChooserDialog", { enabled: true });
        let onChooser: ((ev: { backendNodeId?: number }) => void) | undefined;
        let timeoutId: ReturnType<typeof setTimeout> | undefined;
        try {
          const chooserPromise = new Promise<{ backendNodeId?: number }>((resolve, reject) => {
            onChooser = (ev) => resolve(ev);
            this.cdp.on("Page.fileChooserOpened", onChooser);
            timeoutId = setTimeout(() => {
              reject(
                new Error(
                  `UNACTIONABLE: Clicking ${target.ref} did not open a file chooser dialog.`,
                ),
              );
            }, 5_000);
          });

          await this.cdp
            .send("DOM.scrollIntoViewIfNeeded", { backendNodeId: node.backendNodeId })
            .catch(() => {});
          const quads = (
            (await this.cdp
              .send("DOM.getContentQuads", { backendNodeId: node.backendNodeId })
              .catch(() => ({ quads: [] }))) as { quads: number[][] }
          ).quads;

          if (quads.length > 0 && quads[0]!.length >= 8) {
            const q = quads[0]!;
            const x = (q[0]! + q[2]! + q[4]! + q[6]!) / 4;
            const y = (q[1]! + q[3]! + q[5]! + q[7]!) / 4;
            await this.cdp.send("Input.dispatchMouseEvent", {
              type: "mousePressed",
              x,
              y,
              button: "left",
              clickCount: 1,
            });
            await this.cdp.send("Input.dispatchMouseEvent", {
              type: "mouseReleased",
              x,
              y,
              button: "left",
              clickCount: 1,
            });
          } else {
            await this.cdp.send("Runtime.callFunctionOn", {
              objectId,
              functionDeclaration: "function() { this.click(); }",
              userGesture: true,
            });
          }

          const ev = await chooserPromise;
          if (!ev.backendNodeId) {
            throw new Error("UNACTIONABLE: File chooser opened without a target file input.");
          }
          await this.cdp.send("DOM.setFileInputFiles", {
            files,
            backendNodeId: ev.backendNodeId,
          });
          return files.length;
        } finally {
          if (timeoutId) clearTimeout(timeoutId);
          if (onChooser) this.cdp.off("Page.fileChooserOpened", onChooser);
          await this.cdp.send("Page.setInterceptFileChooserDialog", { enabled: false }).catch(() => {});
        }
      } finally {
        await this.cdp.send("Runtime.releaseObject", { objectId }).catch(() => {});
      }
    }

    if (target?.selector) {
      const locator = this.page.locator(target.selector).first();
      const isInput = await locator.evaluate(
        (el) => el.tagName === "INPUT" && (el as HTMLInputElement).type === "file",
      );
      if (isInput) {
        await locator.setInputFiles(files);
      } else {
        const chooserPromise = this.page.waitForEvent("filechooser", { timeout: 5_000 });
        await locator.click();
        const chooser = await chooserPromise;
        await chooser.setFiles(files);
      }
      return files.length;
    }

    await this.page.locator('input[type="file"]').first().setInputFiles(files);
    return files.length;
  }

  async getConsoleLogs(
    options: {
      readonly level?: "all" | "errors" | "network";
      readonly limit?: number;
    } = {},
  ): Promise<readonly BrowserConsoleEntry[]> {
    this.enableConsoleCapture();
    const level = options.level ?? "all";
    const limit = Math.min(Math.max(1, options.limit ?? 50), MAX_CONSOLE_LOGS);
    const filtered = this.consoleLogs.filter((entry) => {
      if (level === "errors") return entry.level === "error" || entry.level === "assert";
      if (level === "network") return entry.level === "network";
      return true;
    });
    return filtered.slice(-limit);
  }

  async eval<T = unknown>(code: string, options: EvalOptions = {}): Promise<EvalResult<T>> {
    if (this._pendingDialog.value) {
      return {
        ok: false,
        error: {
          name: "DIALOG_OPEN",
          message: this.formatPendingDialogError(),
        },
      };
    }

    const timeoutMs = options.timeoutMs ?? 10_000;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const useIsolated =
        !this.isolatedWorldDisabled &&
        (!options.frameId || options.frameId === "main") &&
        code.includes("__harnessModule");

      let run: Promise<unknown>;
      if (useIsolated) {
        const expression =
          options.args !== undefined
            ? `(async (__args) => {\n${code}\n})(${JSON.stringify([...options.args])})`
            : `(() => { try { return (0, eval)(${JSON.stringify(code)}); } catch { return (new Function(${JSON.stringify(code)}))(); } })()`;

        run = this.inIsolatedWorld(async (contextId) => {
          const res = (await this.cdp.send("Runtime.evaluate", {
            expression,
            contextId,
            returnByValue: true,
            awaitPromise: true,
          })) as {
            result: { value?: unknown; type: string; subtype?: string };
            exceptionDetails?: { text?: string; exception?: { description?: string } };
          };
          if (res.exceptionDetails) {
            throw new Error(
              res.exceptionDetails.exception?.description ||
                res.exceptionDetails.text ||
                "Evaluation error",
            );
          }
          return res.result.value;
        });
      } else {
        const frame = resolveFrameByPath(this.page, options.frameId);
        run =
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
      }

      const value = await Promise.race([
        run,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            void this.cdp.send("Runtime.terminateExecution").catch(() => {});
            reject(new Error(`Browser session RPC timed out after ${timeoutMs}ms`));
          }, timeoutMs);
        }),
      ]);
      return { ok: true, value: value as T, valueType: describeValueType(value) };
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
    if (!this.isolatedWorldDisabled) {
      try {
        const expression = `((code) => {
          const g = globalThis;
          if (!g.__harnessProxyRuntime) {
            const modules = new Map();
            g.__harnessProxyRuntime = {
              registerModule: (id, api) => modules.set(id, api),
            };
            g.__harnessModule = (id) => modules.get(id);
          }
          new Function(code)();
        })(${JSON.stringify(bundleCode)})`;
        await this.inIsolatedWorld(async (contextId) => {
          const res = (await this.cdp.send("Runtime.evaluate", {
            expression,
            contextId,
            returnByValue: true,
          })) as { exceptionDetails?: { text?: string; exception?: { description?: string } } };
          if (res.exceptionDetails) {
            throw new Error(
              res.exceptionDetails.exception?.description ||
                res.exceptionDetails.text ||
                "Failed to load module in isolated world",
            );
          }
        });
        this.loadedModules.add(moduleId);
        return;
      } catch {
        this.isolatedWorldDisabled = true;
      }
    }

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
    this.assertNoPendingDialog();
    const format = options.format ?? "jpeg";
    const quality =
      format === "jpeg"
        ? Math.max(1, Math.min(100, Math.round((options.quality ?? 0.8) * 100)))
        : undefined;
    const maxWidth = options.maxWidth === undefined ? DEFAULT_SCREENSHOT_MAX_WIDTH : options.maxWidth;

    let buf: Buffer;
    let fallbackWidth = this.viewportWidth;
    let fallbackHeight = this.viewportHeight;

    if (options.ref) {
      const objectId = await this.resolveRefObjectId(options.ref);
      try {
        const { node } = (await this.cdp.send("DOM.describeNode", { objectId })) as {
          node: { backendNodeId: number };
        };
        await this.cdp
          .send("DOM.scrollIntoViewIfNeeded", { backendNodeId: node.backendNodeId })
          .catch(() => {});
        const { model } = (await this.cdp.send("DOM.getBoxModel", {
          backendNodeId: node.backendNodeId,
        })) as { model: { border: number[] } };
        const b = model.border;
        const xs = [b[0]!, b[2]!, b[4]!, b[6]!];
        const ys = [b[1]!, b[3]!, b[5]!, b[7]!];
        const lm = (await this.cdp.send("Page.getLayoutMetrics")) as {
          cssVisualViewport?: { pageX: number; pageY: number };
          visualViewport?: { pageX: number; pageY: number };
        };
        const vv = lm.cssVisualViewport ?? lm.visualViewport ?? { pageX: 0, pageY: 0 };
        const clipWidth = Math.max(1, Math.max(...xs) - Math.min(...xs));
        const clipHeight = Math.max(1, Math.max(...ys) - Math.min(...ys));
        const res = (await this.cdp.send("Page.captureScreenshot", {
          format,
          ...(quality !== undefined ? { quality } : {}),
          clip: {
            x: Math.min(...xs) + vv.pageX,
            y: Math.min(...ys) + vv.pageY,
            width: clipWidth,
            height: clipHeight,
            scale: 1,
          },
          captureBeyondViewport: true,
        })) as { data: string };
        buf = Buffer.from(res.data, "base64");
        fallbackWidth = Math.round(clipWidth);
        fallbackHeight = Math.round(clipHeight);
      } finally {
        await this.cdp.send("Runtime.releaseObject", { objectId }).catch(() => {});
      }
    } else if (options.fullPage) {
      const lm = (await this.cdp.send("Page.getLayoutMetrics")) as {
        cssContentSize?: { width: number; height: number };
        contentSize?: { width: number; height: number };
      };
      const content = lm.cssContentSize ??
        lm.contentSize ?? { width: this.viewportWidth, height: this.viewportHeight };
      const clipWidth = Math.max(1, content.width);
      const clipHeight = Math.max(1, Math.min(content.height, MAX_FULL_PAGE_HEIGHT));
      const res = (await this.cdp.send("Page.captureScreenshot", {
        format,
        ...(quality !== undefined ? { quality } : {}),
        clip: { x: 0, y: 0, width: clipWidth, height: clipHeight, scale: 1 },
        captureBeyondViewport: true,
      })) as { data: string };
      buf = Buffer.from(res.data, "base64");
      fallbackWidth = Math.round(clipWidth);
      fallbackHeight = Math.round(clipHeight);
    } else {
      buf = await this.page.screenshot({
        type: format,
        quality,
        fullPage: false,
      });
      const vp = this.page.viewportSize() ?? {
        width: this.viewportWidth,
        height: this.viewportHeight,
      };
      fallbackWidth = vp.width;
      fallbackHeight = vp.height;
    }

    let dims = readImageDimensions(buf) ?? { width: fallbackWidth, height: fallbackHeight };
    let fullImagePath: string | undefined;

    if (maxWidth > 0 && dims.width > maxWidth && process.platform === "darwin") {
      const ext = format === "png" ? "png" : "jpg";
      const token = `${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;
      const fullFile = path.join(os.tmpdir(), `harness-browser-screenshot-full-${token}.${ext}`);
      const thumbFile = path.join(
        os.tmpdir(),
        `harness-browser-screenshot-thumb-${token}.${ext}`,
      );
      const sipsArgs =
        format === "jpeg"
          ? [
              "--resampleWidth",
              String(maxWidth),
              "--setProperty",
              "formatOptions",
              "60",
              fullFile,
              "--out",
              thumbFile,
            ]
          : ["--resampleWidth", String(maxWidth), fullFile, "--out", thumbFile];
      let resizedOk = false;
      try {
        await fs.writeFile(fullFile, buf);
        await execFileAsync("/usr/bin/sips", sipsArgs, { timeout: 10_000 });
        const resized = await fs.readFile(thumbFile);
        buf = resized;
        dims = readImageDimensions(resized) ?? {
          width: maxWidth,
          height: Math.round((dims.height * maxWidth) / dims.width),
        };
        fullImagePath = fullFile;
        this.trackSpilledScreenshot(fullFile);
        resizedOk = true;
      } catch {
        // Fall back to full-res buffer when sips fails without keeping a duplicate temp file.
      } finally {
        await fs.unlink(thumbFile).catch(() => {});
        if (!resizedOk) {
          await fs.unlink(fullFile).catch(() => {});
        }
      }
    }

    const title = await this.page.title().catch(() => this._title.value);
    return {
      mimeType: format === "png" ? "image/png" : "image/jpeg",
      data: buf.toString("base64"),
      width: dims.width,
      height: dims.height,
      url: this.page.url(),
      title,
      ...(fullImagePath ? { fullImagePath } : {}),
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
        const shot = await this.screenshot({ format: "png", maxWidth: 0 });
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
    this.pendingDialogWaiters.clear();
    if (this.activeDialog) {
      const dialog = this.activeDialog;
      this.activeDialog = null;
      this._pendingDialog.value = null;
      await dialog.dismiss().catch(() => {});
    }
    if (this.spilledScreenshotPaths.length > 0) {
      const paths = this.spilledScreenshotPaths.splice(0, this.spilledScreenshotPaths.length);
      await Promise.allSettled(paths.map((filePath) => fs.unlink(filePath)));
    }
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

  private attachPopupPage(openerId: string, popupPage: Page): void {
    void (async () => {
      try {
        const context = popupPage.context();
        const cdp = await context.newCDPSession(popupPage);
        const vp = popupPage.viewportSize() ?? this.getViewport();
        const dpr = this.getDeviceScaleFactor();
        const ownerId = this.sessionManager.getSessionOwner(openerId) ?? openerId;
        const tabId = `${ownerId}:${crypto.randomUUID().slice(0, 8)}`;

        const session = new CdpBrowserSession(
          tabId,
          popupPage,
          cdp,
          vp,
          dpr,
          () => this.notifyTabListeners(),
          (id, childPopup) => this.attachPopupPage(id, childPopup),
        );
        this._sessions.set(tabId, session);

        const scope = this.sessionManager.createSession(session, {
          id: tabId,
          ownerId,
          activate: false,
        });
        scope.onDispose(() => {
          if (this._sessions.get(tabId) === session) {
            this._sessions.delete(tabId);
            void session.dispose();
            this.notifyTabListeners();
          }
        });

        this._sessions.get(openerId)?.recordOpenedSession(tabId);
        this.notifyTabListeners();
      } catch {
        // Ignore popup pages that close before CDP attaches.
      }
    })();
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
      readonly ownerId?: string;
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
      (openerId, popupPage) => this.attachPopupPage(openerId, popupPage),
    );
    this._sessions.set(id, session);

    const scope = this.sessionManager.createSession(session, {
      id,
      ...(options?.ownerId ? { ownerId: options.ownerId } : {}),
    });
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
