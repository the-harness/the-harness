export interface AXNode {
  readonly role: string;
  readonly ref?: string;
  readonly interactive?: boolean;
  readonly inputType?: string;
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

export interface AXTreeSnapshotMeta {
  readonly url: string;
  readonly title: string;
  readonly nodeCount: number;
  readonly refCount: number;
  readonly lastRef?: number;
  readonly epoch: number;
  readonly durationMs: number;
  readonly viewport?: {
    readonly width: number;
    readonly height: number;
    readonly scrollY: number;
    readonly pageHeight: number;
  };
  readonly truncated?: boolean;
  readonly waitTimedOut?: boolean;
}

export interface AXTreeSnapshot {
  readonly role: "WebArea";
  readonly name: string;
  readonly children: readonly AXNode[];
  readonly meta: AXTreeSnapshotMeta;
}

export interface AXSnapshotOptions {
  readonly waitForText?: string;
  readonly timeoutMs?: number;
  readonly maxNodes?: number;
  readonly maxDepth?: number;
  readonly iframeTimeoutMs?: number;
}

export type { BrowserScreenshotOptions, BrowserScreenshotResult } from "@harness/browser";

export interface UploadFilePayload {
  readonly name: string;
  readonly type?: string;
  readonly base64?: string;
  readonly content?: string;
}

export interface KeyModifiers {
  readonly ctrl?: boolean;
  readonly shift?: boolean;
  readonly alt?: boolean;
  readonly meta?: boolean;
  readonly ctrlKey?: boolean;
  readonly shiftKey?: boolean;
  readonly altKey?: boolean;
  readonly metaKey?: boolean;
}

export type AXAction =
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

export type AXActionErrorCode =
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

export type AXActionResult =
  | {
      readonly ok: true;
      readonly ref?: string;
      readonly action: AXAction["action"];
      readonly fileCount?: number;
      readonly target?: string;
      readonly focused?: boolean;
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
