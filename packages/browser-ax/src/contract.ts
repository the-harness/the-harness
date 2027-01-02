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
  readonly ref?: string;
  readonly waitForText?: string;
  readonly timeoutMs?: number;
  readonly maxNodes?: number;
  readonly maxDepth?: number;
  readonly iframeTimeoutMs?: number;
}

export interface MarkdownSnapshotOptions {
  readonly ref?: string;
  readonly maxChars?: number;
}

export interface MarkdownSnapshot {
  readonly url: string;
  readonly title: string;
  readonly markdown: string;
  readonly truncated: boolean;
  readonly charCount: number;
  readonly durationMs: number;
}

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

export type MouseButton = "left" | "right" | "middle";

export type HiddenReason =
  | "display:none"
  | "visibility:hidden"
  | "opacity:0"
  | "zero-size"
  | "detached"
  | "hidden"
  | "outside-viewport";

export interface AXElementDescriptor {
  readonly tag: string;
  readonly role?: string;
  readonly name?: string;
  readonly href?: string;
  readonly text?: string;
}

export type AXAction =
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
      readonly clear?: boolean;
      readonly submit?: boolean;
      readonly force?: boolean;
    }
  | {
      readonly ref: string;
      readonly action: "type";
      readonly text: string;
      readonly clear?: boolean;
      readonly submit?: boolean;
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

export type AXActionErrorCode =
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

export type AXActionResult =
  | {
      readonly ok: true;
      readonly ref?: string;
      readonly action: AXAction["action"];
      readonly element?: AXElementDescriptor;
      readonly fileCount?: number;
      readonly target?: string;
      readonly focused?: boolean;
      readonly valueAfter?: string;
      readonly navigated?: { readonly from: string; readonly to: string };
      readonly noEffect?: boolean;
      readonly note?: string;
      readonly recoveredRef?: string;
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
