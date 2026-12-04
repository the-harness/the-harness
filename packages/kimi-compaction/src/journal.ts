import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { Context } from "@harness/context";
import { inject } from "@harness/di";
import {
  AssistantMessage,
  TextBlock,
  ThinkingBlock,
  ToolCallBlock,
  ToolResultMessage,
  UserMessage,
  extractText,
  type Message,
} from "@harness/llm";
import { KIMI_RECOVERY_FOOTER } from "./instructions.ts";
import { renderPrompt } from "./render.ts";

export interface WireWindow {
  readonly start: number;
  readonly end: number;
}

export interface RecoveryPointer {
  readonly journalPath: string;
  readonly windows: readonly WireWindow[];
}

export const CONTEXT_RECOVERY_HEADING = "## Context Recovery";

/** 与 Web 服务端一致：数据库所在目录就是本机数据目录。 */
function dataDirectory(): string {
  const databasePath = process.env["HARNESS_CHAT_DB"] ?? ".harness/chat.db";
  return resolve(dirname(databasePath === ":memory:" ? ".harness/chat.db" : databasePath));
}

function recordOutput(text: string): string {
  return text.trim().length === 0 ? "[empty]" : text;
}

/**
 * 压缩前把被替换的消息追加到事件日志，并在其后写入 `context.apply_compaction`；
 * 恢复脚注里的窗口行号按这份日志计算。
 */
export class KimiWireJournal {
  readonly journalPath: string;

  constructor() {
    const id = inject(Context).id.replaceAll(/[^a-zA-Z0-9._-]+/g, "_").slice(0, 120);
    this.journalPath = join(
      dataDirectory(),
      "sessions",
      id || "session",
      "agents",
      "main",
      "wire.jsonl",
    );
  }

  private readLines(): string[] {
    try {
      return readFileSync(this.journalPath, "utf8").split("\n").slice(0, -1);
    } catch {
      return [];
    }
  }

  windows(): readonly WireWindow[] {
    const windows: WireWindow[] = [];
    for (const line of this.readLines()) {
      if (!line.includes('"context.apply_compaction"')) continue;
      try {
        const record = JSON.parse(line) as { window?: WireWindow };
        if (record.window !== undefined) windows.push(record.window);
      } catch {
        // 损坏的日志行不影响新的压缩。
      }
    }
    return windows;
  }

  /** 返回本次窗口的行号范围；写失败时返回 undefined，此时恢复脚注会被省略。 */
  record(messages: readonly Message[], summary: string): WireWindow | undefined {
    try {
      const previous = this.windows();
      const lines = this.readLines();
      const start = (previous.at(-1)?.end ?? 0) + 1;
      const records: string[] = [];
      for (const message of messages) records.push(...this.recordLines(message));
      const end = lines.length + records.length;
      if (records.length > 0) {
        mkdirSync(dirname(this.journalPath), { recursive: true });
        appendFileSync(this.journalPath, `${records.join("\n")}\n`, "utf8");
      }
      appendFileSync(
        this.journalPath,
        `${JSON.stringify({
          type: "context.apply_compaction",
          window: { start, end },
          summary: summary.slice(0, 2000),
        })}\n`,
        "utf8",
      );
      return { start, end };
    } catch {
      return undefined;
    }
  }

  private recordLines(message: Message): string[] {
    if (message instanceof UserMessage) {
      return [
        JSON.stringify({
          type: "context.append_message",
          role: "user",
          content: [{ type: "text", text: recordOutput(extractText(message.content)) }],
        }),
      ];
    }
    if (message instanceof AssistantMessage) {
      const lines: string[] = [
        JSON.stringify({ type: "context.append_loop_event", event: { type: "step.begin" } }),
      ];
      for (const block of message.content) {
        if (block instanceof TextBlock) {
          lines.push(
            JSON.stringify({
              type: "context.append_loop_event",
              event: { type: "content.part", part: { type: "text", text: block.text } },
            }),
          );
        } else if (block instanceof ThinkingBlock) {
          lines.push(
            JSON.stringify({
              type: "context.append_loop_event",
              event: { type: "content.part", part: { type: "think", think: block.thinking } },
            }),
          );
        } else if (block instanceof ToolCallBlock) {
          lines.push(
            JSON.stringify({
              type: "context.append_loop_event",
              event: {
                type: "tool.call",
                tool_call_id: block.id,
                name: block.name,
                arguments: block.arguments,
              },
            }),
          );
        }
      }
      lines.push(JSON.stringify({ type: "context.append_loop_event", event: { type: "step.end" } }));
      return lines;
    }
    if (message instanceof ToolResultMessage) {
      return [
        JSON.stringify({
          type: "context.append_loop_event",
          event: {
            type: "tool.result",
            tool_call_id: message.toolCallId,
            name: message.toolName,
            result: { output: recordOutput(extractText(message.content)), is_error: message.isError },
          },
        }),
      ];
    }
    return [];
  }
}

// 脚注逐字取自 Kimi Code。日志只写 append_message / append_loop_event / apply_compaction；
// 脚注里的 `context.undo` / `context.clear` 要等 harness 有撤销与清空会话的操作时才会出现。
export function renderRecoveryFooter(pointer: RecoveryPointer): string {
  const summarized = pointer.windows.length - 1;
  const lines = pointer.windows.map((range, index) => {
    const label = `window ${String(index + 1)}: lines ${String(range.start)}–${String(range.end)}`;
    return index === summarized ? `${label}   ← the conversation this note summarizes` : label;
  });
  const nextStart = pointer.windows[summarized]!.end + 1;
  lines.push(
    `window ${String(pointer.windows.length + 1)} (the one you are in now) starts at line ${String(nextStart)} with the \`context.apply_compaction\` record that carries this note — it is already in your context; no need to read it.`,
  );
  return renderPrompt(KIMI_RECOVERY_FOOTER, {
    wire_path: pointer.journalPath,
    window_lines: lines.map((line) => `  ${line}`).join("\n"),
  }).trimEnd();
}
