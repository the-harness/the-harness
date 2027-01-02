import { domToJpeg, domToPng } from "modern-screenshot";
import type { BrowserScreenshotOptions, BrowserScreenshotResult } from "@harness/browser";

interface HarnessProxyRuntime {
  readonly fromProxyUrl?: (url: string) => string;
  readonly registerModule?: (id: string, api: unknown) => void;
}

declare const __harnessPrivateRuntime: HarnessProxyRuntime | undefined;
declare const __harnessModule:
  | ((id: string) => { getElementByRef?: (ref: string) => Element | null } | undefined)
  | undefined;

const injectedPrivateRuntime: HarnessProxyRuntime | undefined =
  typeof __harnessPrivateRuntime !== "undefined" ? __harnessPrivateRuntime : undefined;

const MAX_FULL_PAGE_HEIGHT = 12_000;

async function captureScreenshot(
  options: BrowserScreenshotOptions = {},
): Promise<BrowserScreenshotResult> {
  const doc = document;
  const win = window;
  const root = doc.documentElement || doc.body;
  if (!root) {
    throw new Error("Document root is not ready for screenshot.");
  }

  let target: Element = root;
  let targetRefRect: DOMRect | null = null;
  if (options.ref) {
    const ax =
      typeof __harnessModule === "function"
        ? (__harnessModule("browser-ax") ?? __harnessModule("ax"))
        : undefined;
    const el = ax?.getElementByRef?.(options.ref) ?? null;
    if (!el || !el.isConnected) {
      throw new Error(`Element ref "${options.ref}" is stale or not found for screenshot.`);
    }
    if (typeof el.scrollIntoView === "function") {
      el.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
    }
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      throw new Error(`Element ref "${options.ref}" has zero size and cannot be captured.`);
    }
    target = el;
    targetRefRect = rect;
  }

  const format = options.format ?? "jpeg";
  const quality = options.quality ?? 0.8;
  const fullPage = !targetRefRect && Boolean(options.fullPage);
  const rawWidth = targetRefRect
    ? Math.max(1, Math.round(targetRefRect.width))
    : Math.max(1, Math.round(fullPage ? root.scrollWidth : win.innerWidth));
  const rawHeight = targetRefRect
    ? Math.max(1, Math.round(targetRefRect.height))
    : Math.max(
        1,
        Math.round(
          fullPage ? Math.min(root.scrollHeight, MAX_FULL_PAGE_HEIGHT) : win.innerHeight,
        ),
      );

  const maxWidth = options.maxWidth;
  const scale = maxWidth && maxWidth > 0 && rawWidth > maxWidth ? maxWidth / rawWidth : 1;
  const width = Math.max(1, Math.round(rawWidth * scale));
  const height = Math.max(1, Math.round(rawHeight * scale));

  const rootBackground = win.getComputedStyle(root).backgroundColor;
  const background =
    rootBackground === "rgba(0, 0, 0, 0)" && doc.body
      ? win.getComputedStyle(doc.body).backgroundColor
      : rootBackground;

  const renderOptions = {
    width: rawWidth,
    height: rawHeight,
    scale,
    quality,
    backgroundColor: background === "rgba(0, 0, 0, 0)" ? "Canvas" : background,
    filter: (node: Node) => !(node instanceof Element && node.tagName === "NOSCRIPT"),
    ...(!targetRefRect && !fullPage && (win.scrollX !== 0 || win.scrollY !== 0)
      ? { style: { transform: `translate(${-win.scrollX}px, ${-win.scrollY}px)` } }
      : {}),
  };

  const dataUrl =
    format === "png"
      ? await domToPng(target, renderOptions)
      : await domToJpeg(target, renderOptions);
  const commaIdx = dataUrl.indexOf(",");
  const data = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
  const url = injectedPrivateRuntime?.fromProxyUrl
    ? injectedPrivateRuntime.fromProxyUrl(win.location.href)
    : win.location.href;

  return {
    mimeType: format === "png" ? "image/png" : "image/jpeg",
    data,
    width,
    height,
    url,
    title: doc.title || "",
  };
}

const screenshotApi = Object.freeze({
  captureScreenshot,
});

injectedPrivateRuntime?.registerModule?.("browser-screenshot", screenshotApi);
