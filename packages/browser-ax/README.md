```ts
// @harness/browser-ax
interface AXNode {
  readonly role: string;
  readonly ref?: string; // Stable for the same element in this document, valid in the latest capture
  readonly interactive?: boolean; // Control, focusable target, or pointer-clickable element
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
  readonly ref?: string; // Scope capture to a subtree rooted at this ref
  readonly waitForText?: string; // Visible document text, case insensitive
  readonly timeoutMs?: number; // Text wait, default 3000 ms, capped at 10000 ms
  readonly maxNodes?: number;
  readonly maxDepth?: number;
  readonly iframeTimeoutMs?: number;
}

interface MarkdownSnapshotOptions {
  readonly ref?: string; // Extract markdown only from this subtree
  readonly maxChars?: number; // Character budget (default 40000)
}

interface MarkdownSnapshot {
  readonly url: string;
  readonly title: string;
  readonly markdown: string;
  readonly truncated: boolean;
  readonly charCount: number;
  readonly durationMs: number;
}

type MouseButton = "left" | "right" | "middle";

type HiddenReason =
  | "display:none"
  | "visibility:hidden"
  | "opacity:0"
  | "zero-size"
  | "detached"
  | "hidden"
  | "outside-viewport";

interface AXElementDescriptor {
  readonly tag: string;
  readonly role?: string;
  readonly name?: string;
  readonly href?: string;
  readonly text?: string;
}

type AXAction =
  | {
      readonly ref: string;
      readonly action: "click";
      readonly double?: boolean;
      readonly button?: MouseButton;
      readonly modifiers?: KeyModifiers;
      readonly allowHidden?: boolean;
      readonly force?: boolean;
    }
  | {
      readonly ref: string;
      readonly action: "hover";
      readonly allowHidden?: boolean;
      readonly force?: boolean;
    }
  | {
      readonly ref: string;
      readonly action: "fill";
      readonly value: string;
      readonly clear?: boolean; // Default true
      readonly submit?: boolean; // Press Enter after filling
      readonly force?: boolean;
    }
  | {
      readonly ref: string;
      readonly action: "type";
      readonly text: string;
      readonly clear?: boolean; // Default false
      readonly submit?: boolean; // Press Enter after typing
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
      readonly action: "press";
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
      readonly action: "drag";
      readonly from: string;
      readonly to: string;
      readonly force?: boolean;
    }
  | {
      readonly ref: string;
      readonly action: "upload";
      readonly files: readonly UploadFilePayload[];
      readonly force?: boolean;
    }
  | {
      readonly action: "wait";
      readonly text?: string;
      readonly textGone?: string;
      readonly url?: string;
      readonly seconds?: number;
      readonly timeoutMs?: number;
    };

type AXActionErrorCode =
  | "STALE_REF"
  | "AMBIGUOUS"
  | "DISABLED"
  | "READONLY"
  | "NOT_VISIBLE"
  | "OCCLUDED"
  | "NOT_EDITABLE"
  | "NOT_SELECT"
  | "OPTION_NOT_FOUND"
  | "NOT_FILE_INPUT"
  | "INVALID_FILES"
  | "INVALID_KEY"
  | "WAIT_TIMEOUT"
  | "NO_FRAME_BRIDGE"
  | "INVALID_REF"
  | "INVALID_ACTION"
  | "UNKNOWN_ACTION"
  | "OUTCOME_UNKNOWN";

type AXActionResult =
  | {
      readonly ok: true;
      readonly ref?: string;
      readonly action: AXAction["action"];
      readonly element?: AXElementDescriptor;
      readonly fileCount?: number;
      readonly target?: string;
      readonly focused?: boolean; // Whether the field has keyboard focus after filling/typing
      readonly valueAfter?: string; // Post-write verified value
      readonly navigated?: { readonly from: string; readonly to: string };
      readonly noEffect?: boolean; // True when click caused no URL, scroll, or DOM change
      readonly note?: string;
      readonly recoveredRef?: string; // Set when a stale ref was uniquely auto-recovered
    }
  | {
      readonly ok: false;
      readonly ref?: string;
      readonly action?: string;
      readonly error: AXActionErrorCode;
      readonly message: string;
      readonly element?: AXElementDescriptor;
      readonly hiddenReason?: HiddenReason;
      readonly readonly?: boolean;
      readonly blockerTag?: string;
      readonly blockerText?: string;
    };

// Browser-session-scoped DI service (injects BrowserSession from current session Scope)
class BrowserAxService {
  observe(options?: AXSnapshotOptions): Promise<AXTreeSnapshot>; // Capture AX tree with refs
  extractMarkdown(options?: MarkdownSnapshotOptions): Promise<MarkdownSnapshot>; // Extract hidden-pruned Markdown
  act(action: AXAction): Promise<AXActionResult>; // Execute closed-loop action with honest receipts
  evalOnRef<T = unknown>(ref: string, code: string, options?: { readonly timeoutMs?: number }): Promise<EvalResult<T>>; // Evaluate JS in the module's isolated world with ref bound as this
}
```
