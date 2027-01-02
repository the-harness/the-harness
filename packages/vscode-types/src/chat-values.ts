import { MarkdownString } from "./editing.ts";
import type { Uri } from "./uri.ts";

export const ChatResultFeedbackKind = {
  Unhelpful: 0,
  Helpful: 1,
  0: "Unhelpful",
  1: "Helpful",
} as const;
export type ChatResultFeedbackKind = 0 | 1;
export const ChatInputNotificationSeverity = {
  Info: 0,
  Warning: 1,
  Error: 2,
  0: "Info",
  1: "Warning",
  2: "Error",
} as const;
export type ChatInputNotificationSeverity = 0 | 1 | 2;

class ChatMarkdownValue {
  value: MarkdownString;
  constructor(value: string | MarkdownString) {
    if (typeof value !== "string" && value.isTrusted === true)
      throw new Error(
        "The boolean form of MarkdownString.isTrusted is NOT supported for chat participants.",
      );
    this.value = typeof value === "string" ? new MarkdownString(value) : value;
  }
}
export class ChatResponseMarkdownPart extends ChatMarkdownValue {}
export class ChatResponseWarningPart extends ChatMarkdownValue {}
export class ChatResponseInfoPart extends ChatMarkdownValue {}
export class ChatResponseMarkdownWithVulnerabilitiesPart extends ChatMarkdownValue {
  constructor(value: string | MarkdownString, public vulnerabilities: unknown[]) {
    super(value);
  }
}
export class ChatResponseFileTreePart {
  constructor(public value: { name: string; children?: unknown[] }[], public baseUri: Uri) {
  }
}
export class ChatResponseAnchorPart {
  value2: unknown;
  title?: string;
  constructor(public value: unknown, title?: string) {
    this.value2 = value;
    this.title = title;
  }
}
export class ChatResponseProgressPart {
  constructor(public value: string) {
  }
}
export class ChatResponseThinkingProgressPart {
  constructor(public value: string | string[], public id?: string, public metadata?: Record<string, unknown>) {
  }
}
export class ChatResponseReferencePart {
  constructor(public value: unknown, public iconPath?: unknown, public options?: unknown) {
  }
}
export class ChatResponseCommandButtonPart {
  constructor(public value: { title: string; command: string; arguments?: unknown[] }) {
  }
}
export class ChatRequestTurn {
  constructor(
    readonly prompt: string,
    readonly command: string | undefined,
    readonly references: unknown[],
    readonly participant: string,
    readonly toolReferences: unknown[],
    readonly editedFileEvents?: unknown[],
    readonly id?: string,
    readonly modelId?: string,
  ) {
  }
}
class ChatResponseTurnValue {
  constructor(readonly response: unknown[], readonly result: unknown, readonly participant: string, readonly command?: string) {
  }
}
export class ChatResponseTurn extends ChatResponseTurnValue {}
export class ChatResponseTurn2 extends ChatResponseTurnValue {}
