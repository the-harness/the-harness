```ts
// @harness/browser-ax
interface AXNode {
  readonly role: string;
  readonly ref?: string; // Stable for the same element in this document, valid in the latest capture
  readonly interactive?: boolean; // Control or focusable target
  readonly inputType?: string; // Non-text HTML input type
  readonly name?: string;
  readonly description?: string;
  readonly value?: string;
  readonly placeholder?: string;
  readonly href?: string;
  readonly level?: number;
  readonly disabled?: boolean;
  readonly checked?: boolean | "mixed";
  readonly expanded?: boolean;
  readonly selected?: boolean;
  readonly pressed?: boolean | "mixed";
  readonly required?: boolean;
  readonly readonly?: boolean;
  readonly invalid?: boolean | string;
  readonly current?: string;
  readonly modal?: boolean;
  readonly focused?: boolean;
  readonly activeDescendant?: boolean;
  readonly activeDescendantId?: string;
  readonly children?: readonly AXNode[];
}

interface AXTreeSnapshotMeta {
  readonly url: string;
  readonly title: string;
  readonly nodeCount: number;
  readonly refCount: number;
  readonly lastRef?: number; // Highest element number allocated in this session
  readonly epoch: number;
  readonly durationMs: number;
  readonly viewport?: {
    readonly width: number;
    readonly height: number;
    readonly scrollY: number;
    readonly pageHeight: number;
  };
  readonly truncated?: boolean; // Capture hit maxNodes
  readonly waitTimedOut?: boolean; // Current snapshot returned without the requested text
}

interface AXTreeSnapshot {
  readonly role: "WebArea";
  readonly name: string;
  readonly children: readonly AXNode[];
  readonly meta: AXTreeSnapshotMeta;
}

interface AXSnapshotOptions {
  readonly waitForText?: string; // Visible document text, case insensitive
  readonly timeoutMs?: number; // Text wait, default 3000 ms, capped at 10000 ms
  readonly maxNodes?: number;
  readonly maxDepth?: number;
  readonly iframeTimeoutMs?: number;
}

interface BrowserScreenshotOptions {
  readonly format?: "png" | "jpeg";
  readonly quality?: number;
  readonly fullPage?: boolean;
}

interface BrowserScreenshotResult {
  readonly mimeType: "image/png" | "image/jpeg";
  readonly data: string;
  readonly width: number;
  readonly height: number;
  readonly url: string;
  readonly title: string;
}

interface UploadFilePayload {
  readonly name: string;
  readonly type?: string;
  readonly base64?: string;
  readonly content?: string;
}

interface KeyModifiers {
  readonly ctrl?: boolean;
  readonly shift?: boolean;
  readonly alt?: boolean;
  readonly meta?: boolean;
  readonly ctrlKey?: boolean;
  readonly shiftKey?: boolean;
  readonly altKey?: boolean;
  readonly metaKey?: boolean;
}

type AXAction =
  | { readonly ref: string; readonly action: "click"; readonly force?: boolean }
  | { readonly ref: string; readonly action: "hover"; readonly force?: boolean }
  | {
      readonly ref: string;
      readonly action: "fill";
      readonly value: string;
      readonly force?: boolean;
    }
  | {
      readonly ref: string;
      readonly action: "select";
      readonly value: string;
      readonly force?: boolean;
    }
  | {
      readonly ref?: string;
      readonly action: "pressKey";
      readonly key: string;
      readonly modifiers?: KeyModifiers;
      readonly force?: boolean;
    }
  | {
      readonly ref?: string;
      readonly action: "scroll";
      readonly deltaX?: number;
      readonly deltaY?: number;
    }
  | {
      readonly ref: string;
      readonly action: "uploadFile";
      readonly files: readonly UploadFilePayload[];
      readonly force?: boolean;
    };

type AXActionErrorCode =
  | "STALE_REF"
  | "DISABLED"
  | "NOT_VISIBLE"
  | "OCCLUDED"
  | "NOT_EDITABLE"
  | "NOT_SELECT"
  | "OPTION_NOT_FOUND"
  | "NOT_FILE_INPUT"
  | "INVALID_FILES"
  | "INVALID_KEY"
  | "NO_FRAME_BRIDGE"
  | "INVALID_REF"
  | "INVALID_ACTION"
  | "UNKNOWN_ACTION";

type AXActionResult =
  | {
      readonly ok: true;
      readonly ref?: string;
      readonly action: AXAction["action"];
      readonly fileCount?: number;
      readonly target?: string;
      readonly focused?: boolean; // Whether the field has keyboard focus after filling
    }
  | {
      readonly ok: false;
      readonly ref?: string;
      readonly action?: string;
      readonly error: AXActionErrorCode;
      readonly message: string;
      readonly blockerTag?: string;
      readonly blockerText?: string;
    };

// Browser-session-scoped DI service (injects BrowserSession from current session Scope)
class BrowserAxService {
  observe(options?: AXSnapshotOptions): Promise<AXTreeSnapshot>; // Capture AX tree with refs
  screenshot(options?: BrowserScreenshotOptions): Promise<BrowserScreenshotResult>; // Capture page screenshot
  act(action: AXAction): Promise<AXActionResult>; // Execute closed-loop action on a ref
}
```
