import { fileURLToPath } from "node:url";
import { BrowserSession, type EvalResult } from "@harness/browser";
import { bundleEsm } from "@harness/bundler";
import { inject, onServiceInit } from "@harness/di";
import type {
  AXAction,
  AXActionResult,
  AXSnapshotOptions,
  AXTreeSnapshot,
  BrowserScreenshotOptions,
  BrowserScreenshotResult,
} from "./contract.ts";

const AX_MODULE_ID = "browser-ax";
const actionLabels: Record<AXAction["action"], string> = {
  click: "Clicking",
  hover: "Hovering",
  fill: "Filling in",
  select: "Selecting an option",
  pressKey: "Pressing a key",
  scroll: "Scrolling",
  uploadFile: "Attaching a file",
};

let cachedBundlePromise: Promise<string> | null = null;

function loadClientBundle(): Promise<string> {
  if (!cachedBundlePromise) {
    cachedBundlePromise = (async () => {
      const entry = fileURLToPath(new URL("./client/ax-module.ts", import.meta.url));
      const bundle = await bundleEsm({ entry, platform: "browser" });
      const entryAsset = bundle.assets[bundle.entry];
      if (!entryAsset) {
        throw new Error("Failed to bundle @harness/browser-ax client module.");
      }
      const rawCode = Buffer.from(entryAsset.code)
        .toString("utf8")
        .replace(/\bexport\s*\{\s*\}\s*;?\s*$/, "");
      return `((__harnessPrivateRuntime) => {\n${rawCode}\n})(typeof __harnessProxyRuntime !== "undefined" ? __harnessProxyRuntime : typeof __harnessPrivateRuntime !== "undefined" ? __harnessPrivateRuntime : undefined);`;
    })().catch((err) => {
      cachedBundlePromise = null;
      throw err;
    });
  }
  return cachedBundlePromise;
}

export class BrowserAxService {
  private readonly session = inject(BrowserSession);
  private clientBundle: string | null = null;
  private lastRef = 0;

  constructor() {
    onServiceInit(async () => {
      this.clientBundle = await loadClientBundle();
    });
  }

  private getClientBundle(): string {
    if (!this.clientBundle) {
      throw new Error("BrowserAxService not initialized; await scope.ready() before use.");
    }
    return this.clientBundle;
  }

  private async readDocument<T>(read: () => Promise<EvalResult<T | null>>) {
    await this.session.ensureModule(AX_MODULE_ID, this.getClientBundle());
    const result = await read();
    // Navigation can replace the document after installation. Retry only a missing reader.
    if (!result.ok || result.value !== null) return result;
    await this.session.ensureModule(AX_MODULE_ID, this.getClientBundle());
    return read();
  }

  async observe(options: AXSnapshotOptions = {}): Promise<AXTreeSnapshot> {
    const res = await this.readDocument(() =>
      this.session.eval<AXTreeSnapshot | null>(
        `return __harnessModule("browser-ax")?.buildAXTree(document, __args[0]) ?? null;`,
        {
          args: [{ ...options, refOffset: this.lastRef }],
          activity: options.waitForText ? "Waiting for text" : "Reading page",
        },
      ),
    );
    if (!res.ok || !res.value) {
      throw new Error(res.error?.message ?? "Failed to capture AX tree snapshot.");
    }
    // The module starts fresh in each document. Never recycle a previous page's ref.
    this.lastRef = Math.max(this.lastRef, res.value.meta.lastRef ?? 0);
    return res.value;
  }

  async screenshot(options: BrowserScreenshotOptions = {}): Promise<BrowserScreenshotResult> {
    if (this.session.screenshot) {
      return await this.session.screenshot(options);
    }
    const res = await this.readDocument(() =>
      this.session.eval<BrowserScreenshotResult | null>(
        `return __harnessModule("browser-ax")?.captureScreenshot(__args[0]) ?? null;`,
        { args: [options], timeoutMs: 20_000, activity: "Taking screenshot" },
      ),
    );
    if (!res.ok || !res.value) {
      throw new Error(res.error?.message ?? "Failed to capture browser screenshot.");
    }
    return res.value;
  }

  async act(action: AXAction): Promise<AXActionResult> {
    await this.session.ensureModule(AX_MODULE_ID, this.getClientBundle());
    const res = await this.session.eval<AXActionResult | null>(
      `return __harnessModule("browser-ax")?.performAction(__args[0]) ?? null;`,
      {
        args: [action],
        activity: [actionLabels[action.action], action.ref].filter(Boolean).join(" "),
      },
    );
    if (res.ok && res.value === null) {
      return {
        ok: false,
        ref: action.ref,
        action: action.action,
        error: "STALE_REF",
        message: "The page changed before the action could run.",
      };
    }
    if (!res.ok || !res.value) {
      return {
        ok: false,
        ref: action.ref,
        action: action.action,
        error: "UNKNOWN_ACTION",
        message: res.error?.message ?? "Failed to execute browser action.",
      };
    }
    return res.value;
  }
}

export {
  type AXAction,
  type AXActionErrorCode,
  type AXActionResult,
  type AXNode,
  type AXSnapshotOptions,
  type AXTreeSnapshot,
  type AXTreeSnapshotMeta,
  type BrowserScreenshotOptions,
  type BrowserScreenshotResult,
  type KeyModifiers,
  type UploadFilePayload,
} from "./contract.ts";
