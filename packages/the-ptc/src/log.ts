import { ImageBlock, TextBlock, type ContentBlock } from "@harness/llm";
import { spillOutputIfNeeded } from "./spill.ts";
import type { PtcLogEntry } from "./types.ts";

const FOLD_THRESHOLD = 3;
const MAX_FOLD_EXAMPLES = 3;

function inlineText(blocks: readonly ContentBlock[]): string | undefined {
  if (blocks.length !== 1) return undefined;
  const first = blocks[0];
  if (first instanceof TextBlock && !first.text.includes("\n")) {
    return first.text;
  }
  return undefined;
}

function entryKey(entry: PtcLogEntry): string {
  const parts = entry.blocks.map((b) => {
    if (b instanceof TextBlock) return `t:${b.text}`;
    if (b instanceof ImageBlock) return `i:${b.mimeType}:${b.filename ?? ""}`;
    return "o";
  });
  return `${entry.type}\0${entry.op}\0${parts.join("\0")}`;
}

export function formatPtcLogEntryLines(entry: PtcLogEntry): string[] {
  const inline = inlineText(entry.blocks);
  if (inline !== undefined) {
    return [`[${entry.type}] ${entry.op} ${inline}`];
  }
  const lines = [`[${entry.type}] ${entry.op}`];
  for (const block of entry.blocks) {
    if (block instanceof TextBlock) lines.push(block.text);
    else if (block instanceof ImageBlock) lines.push(`[image: ${block.mimeType}]`);
  }
  return lines;
}

/** Collapse repeated info entries by exact match and by op, keeping explicit/warn/error entries intact in order. */
export function renderPtcLogs(options: {
  readonly entries: readonly PtcLogEntry[];
  readonly callId: string;
  readonly scratchDir: string;
}): readonly ContentBlock[] {
  const { entries, callId, scratchDir } = options;
  if (entries.length === 0) return [];

  const exactCounts = new Map<string, { entry: PtcLogEntry; count: number }>();
  const ordered: { entry: PtcLogEntry; key: string }[] = [];

  for (const entry of entries) {
    if (entry.type === "inspect") {
      ordered.push({ entry, key: "" });
      continue;
    }
    const key = entryKey(entry);
    const existing = exactCounts.get(key);
    if (existing) {
      existing.count++;
    } else {
      exactCounts.set(key, { entry, count: 1 });
      ordered.push({ entry, key });
    }
  }

  const infoByOp = new Map<string, { preview?: string; count: number }[]>();
  for (const item of ordered) {
    if (item.entry.type !== "info") continue;
    const list = infoByOp.get(item.entry.op) ?? [];
    list.push({
      preview: inlineText(item.entry.blocks),
      count: exactCounts.get(item.key)!.count,
    });
    infoByOp.set(item.entry.op, list);
  }

  const emittedFoldedOps = new Set<string>();
  const blocks: ContentBlock[] = [];

  for (const item of ordered) {
    const { entry, key } = item;
    if (entry.type === "inspect") {
      const inline = inlineText(entry.blocks);
      if (inline !== undefined) {
        blocks.push(TextBlock.create({ text: `[inspect] ${entry.op} ${inline}` }));
      } else {
        blocks.push(TextBlock.create({ text: `[inspect] ${entry.op}` }));
        if (entry.blocks.length > 0) {
          blocks.push(...entry.blocks);
        }
      }
      continue;
    }

    const count = exactCounts.get(key)!.count;
    if (entry.type === "info") {
      const group = infoByOp.get(entry.op)!;
      const totalInGroup = group.reduce((sum, g) => sum + g.count, 0);
      if (group.length > FOLD_THRESHOLD) {
        if (emittedFoldedOps.has(entry.op)) continue;
        emittedFoldedOps.add(entry.op);
        const examples = group
          .slice(0, MAX_FOLD_EXAMPLES)
          .map((g) => g.preview)
          .filter((d): d is string => Boolean(d));
        const remaining = group.length - examples.length;
        const suffix =
          examples.length > 0
            ? ` (${examples.join(", ")}${remaining > 0 ? `, ... +${remaining}` : ""})`
            : "";
        blocks.push(TextBlock.create({ text: `[info] ${entry.op} ×${totalInGroup}${suffix}` }));
        continue;
      }
    }

    const inline = inlineText(entry.blocks);
    if (inline !== undefined) {
      const base = `[${entry.type}] ${entry.op} ${inline}`;
      blocks.push(TextBlock.create({ text: count > 1 ? `${base} ×${count}` : base }));
    } else {
      const header = `[${entry.type}] ${entry.op}`;
      blocks.push(TextBlock.create({ text: count > 1 ? `${header} ×${count}` : header }));
      if (entry.blocks.length > 0) {
        blocks.push(...entry.blocks);
      }
    }
  }

  return spillOutputIfNeeded({ blocks, callId, scratchDir });
}
