import type { ThinkingBlock, ToolCallBlock } from "@harness/llm";

export {
  ChatDurationField,
  ChatTimestampField,
} from "@harness/chat-session/types";

export interface ToolDiffLine {
  readonly type: "add" | "del" | "ctx";
  readonly text: string;
}

export interface ToolCallItem {
  readonly id: string;
  readonly name: string;
  readonly title?: string;
  readonly args?: string;
  readonly target?: string;
  readonly range?: string;
  readonly command?: string;
  readonly output?: string;
  readonly added?: number;
  readonly removed?: number;
  readonly diff?: readonly ToolDiffLine[];
  readonly status?: "running" | "ok" | "error";
  readonly duration?: string;
}

export type ActivityItem =
  | {
      readonly kind: "thinking";
      readonly id: string;
      readonly text: string;
      readonly duration?: string;
      readonly streaming?: boolean;
      readonly block?: ThinkingBlock;
    }
  | {
      readonly kind: "tool";
      readonly id: string;
      readonly tool: ToolCallItem;
      readonly block?: ToolCallBlock;
    };
