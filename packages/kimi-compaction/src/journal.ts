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

/** Matches Web server: the database directory is the local data directory. */
function dataDirectory(): string {
  const dataDir = process.env["HARNESS_DATA_DIR"];
  return resolve(dataDir && dataDir !== ":memory:" ? dataDir : ".harness/data");
}

function recordOutput(text: string): string {
  return text.trim().length === 0 ? "[empty]" : text;
}

export class KimiWireJournal {
  readonly journalPath: string;

  constructor() {
    const id = inject(Context)
      .id.replaceAll(/[^a-zA-Z0-9._-]+/g, "_")
      .slice(0, 120);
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
        // Corrupted log lines do not block new compactions.
      }
    }
    return windows;
  }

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
      lines.push(
        JSON.stringify({ type: "context.append_loop_event", event: { type: "step.end" } }),
      );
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
            result: {
              output: recordOutput(extractText(message.content)),
              is_error: message.isError,
            },
          },
        }),
      ];
    }
    return [];
  }
}

// Footnote taken verbatim from Kimi Code. The log only records append_message / append_loop_event / apply_compaction;
// `context.undo` / `context.clear` in the footnote will only appear once harness supports undo/clear.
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
