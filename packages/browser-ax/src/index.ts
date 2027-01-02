import { fileURLToPath } from "node:url";
import { BrowserSession, type EvalResult } from "@harness/browser";
import { bundleEsm } from "@harness/bundler";
import { inject, onServiceInit } from "@harness/di";
import { watch } from "reactivity";
import type {
  AXAction,
  AXActionResult,
  AXSnapshotOptions,
  AXTreeSnapshot,
  MarkdownSnapshot,
  MarkdownSnapshotOptions,
} from "./contract.ts";

const AX_MODULE_ID = "browser-ax";
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as new (
  ...args: string[]
) => unknown;

function isAsyncExpression(src: string): boolean {
  try {
    new AsyncFunction(`return (${src});`);
    return true;
  } catch {
    return false;
  }
}
const actionLabels: Record<AXAction["action"], string> = {
  click: "Clicking",
  hover: "Hovering",
  fill: "Filling in",
  type: "Typing into",
  select: "Selecting an option",
  press: "Pressing a key",
  scroll: "Scrolling",
  drag: "Dragging",
  upload: "Attaching a file",
  wait: "Waiting",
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

  private waitForPostUnloadNavigation(urlBefore: string, timeoutMs = 5_000): Promise<string | undefined> {
    return new Promise((resolve) => {
      let settled = false;
      let stopWatch: (() => void) | undefined;
      const finish = (value: string | undefined) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        stopWatch?.();
        resolve(value);
      };
      const timer = setTimeout(() => {
        const current = this.session.url.value;
        finish(current !== urlBefore ? current : undefined);
      }, timeoutMs);
      stopWatch = watch(
        () => [this.session.url.value, this.session.loading.value] as const,
        ([url, loading]) => {
          if (url !== urlBefore && !loading) {
            finish(url);
          }
        },
        { immediate: true },
      );
    });
  }

  async extractMarkdown(options: MarkdownSnapshotOptions = {}): Promise<MarkdownSnapshot> {
    const res = await this.readDocument(() =>
      this.session.eval<MarkdownSnapshot | null>(
        `return __harnessModule("browser-ax")?.extractMarkdown(document, __args[0]) ?? null;`,
        {
          args: [options],
          activity: "Reading page markdown",
        },
      ),
    );
    if (!res.ok || !res.value) {
      throw new Error(res.error?.message ?? "Failed to extract page markdown.");
    }
    return res.value;
  }

  private waitForPostUnloadNavigation(urlBefore: string, timeoutMs = 5_000): Promise<string | undefined> {
    return new Promise((resolve) => {
      let settled = false;
      let stopWatch: (() => void) | undefined;
      const finish = (value: string | undefined) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        stopWatch?.();
        resolve(value);
      };
      const timer = setTimeout(() => {
        const current = this.session.url.value;
        finish(current !== urlBefore ? current : undefined);
      }, timeoutMs);
      stopWatch = watch(
        () => [this.session.url.value, this.session.loading.value] as const,
        ([url, loading]) => {
          if (url !== urlBefore && !loading) {
            finish(url);
          }
        },
        { immediate: true },
      );
    });
  }

  async act(action: AXAction): Promise<AXActionResult> {
    await this.session.ensureModule(AX_MODULE_ID, this.getClientBundle());
    const actionRef = "ref" in action ? action.ref : "from" in action ? action.from : undefined;
    const evalTimeoutMs =
      action.action === "wait"
        ? (action.seconds !== undefined
            ? Math.min(Math.max(0, action.seconds), 60) * 1000
            : Math.min(Math.max(action.timeoutMs ?? 10_000, 100), 60_000)) + 5_000
        : undefined;
    const urlBefore = this.session.url.value;
    const res = await this.session.eval<AXActionResult | null>(
      `return __harnessModule("browser-ax")?.performAction(__args[0]) ?? null;`,
      {
        args: [action],
        ...(evalTimeoutMs ? { timeoutMs: evalTimeoutMs } : {}),
        activity: [actionLabels[action.action], actionRef].filter(Boolean).join(" "),
      },
    );
    if (res.ok && res.value === null) {
      return {
        ok: false,
        ref: actionRef,
        action: action.action,
        error: "STALE_REF",
        message: "The page changed before the action could run.",
      };
    }
    if (!res.ok && res.error?.message === "Proxied frame unloaded before RPC completed") {
      const navigatedTo = await this.waitForPostUnloadNavigation(urlBefore);
      if (navigatedTo !== undefined) {
        return {
          ok: true,
          ref: actionRef,
          action: action.action,
          navigated: { from: urlBefore, to: navigatedTo },
        };
      }
    }
    if (!res.ok || !res.value) {
      return {
        ok: false,
        ref: actionRef,
        action: action.action,
        error: "OUTCOME_UNKNOWN",
        message: res.error?.message ?? "Failed to execute browser action.",
      };
    }
    return res.value;
  }

  private waitForPostUnloadNavigation(urlBefore: string, timeoutMs = 5_000): Promise<string | undefined> {
    return new Promise((resolve) => {
      let settled = false;
      let stopWatch: (() => void) | undefined;
      const finish = (value: string | undefined) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        stopWatch?.();
        resolve(value);
      };
      const timer = setTimeout(() => {
        const current = this.session.url.value;
        finish(current !== urlBefore ? current : undefined);
      }, timeoutMs);
      stopWatch = watch(
        () => [this.session.url.value, this.session.loading.value] as const,
        ([url, loading]) => {
          if (url !== urlBefore && !loading) {
            finish(url);
          }
        },
        { immediate: true },
      );
    });
  }

  async evalOnRef<T = unknown>(
    ref: string,
    code: string,
    options: { readonly timeoutMs?: number } = {},
  ): Promise<EvalResult<T>> {
    await this.session.ensureModule(AX_MODULE_ID, this.getClientBundle());
    const src = code.trim();
    const isFn = /^(async\b\s*)?(function\b|\([^()]*\)\s*=>|[A-Za-z_$][\w$]*\s*=>)/.test(src);
    const invoke = isFn
      ? `return await (${src}).call(__el, __el);`
      : isAsyncExpression(src)
        ? `return await (async function() { return (${src}); }).call(__el);`
        : `return await (async function() { ${src} }).call(__el);`;
    const wrapped = `
const __mod = __harnessModule("browser-ax");
const __el = __mod ? await __mod.resolveElementByRef(__args[0]) : null;
if (!__el) throw new Error("STALE_REF: Ref " + __args[0] + " is no longer on the page.");
${invoke}
`;
    return await this.session.eval<T>(wrapped, {
      args: [ref],
      ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
      activity: `Evaluating on ${ref}`,
    });
  }
}

export {
  type AXAction,
  type AXActionErrorCode,
  type AXActionResult,
  type AXElementDescriptor,
  type AXNode,
  type AXSnapshotOptions,
  type AXTreeSnapshot,
  type AXTreeSnapshotMeta,
  type HiddenReason,
  type KeyModifiers,
  type MarkdownSnapshot,
  type MarkdownSnapshotOptions,
  type MouseButton,
  type UploadFilePayload,
} from "./contract.ts";
