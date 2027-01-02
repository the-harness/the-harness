import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ImageBlock, TextBlock, type ContentBlock } from "@harness/llm";

export const MAX_INLINE_CHARS = 30_000;
export const MAX_INLINE_LINES = 500;
export const MAX_INLINE_IMAGES = 8;
const HEAD_CHARS = 12_000;
const TAIL_CHARS = 12_000;

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function sliceHeadAtLineBoundary(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const slice = text.slice(0, maxChars);
  const lastNewline = slice.lastIndexOf("\n");
  return lastNewline > maxChars * 0.5 ? slice.slice(0, lastNewline) : slice;
}

function sliceTailAtLineBoundary(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const start = text.length - maxChars;
  const slice = text.slice(start);
  const firstNewline = slice.indexOf("\n");
  return firstNewline !== -1 && firstNewline < maxChars * 0.5
    ? slice.slice(firstNewline + 1)
    : slice;
}

export function spillOutputIfNeeded(options: {
  readonly blocks: readonly ContentBlock[];
  readonly callId: string;
  readonly scratchDir?: string;
}): readonly ContentBlock[] {
  const { blocks, callId } = options;
  if (blocks.length === 0) return [];

  const textParts: string[] = [];
  const images: ImageBlock[] = [];
  for (const block of blocks) {
    if (block instanceof TextBlock) {
      textParts.push(block.text);
    } else if (block instanceof ImageBlock) {
      images.push(block);
    }
  }

  const out: ContentBlock[] = [];
  const rawText = textParts.join("\n");
  if (rawText.length > 0) {
    const lines = rawText.split("\n").length;
    if (rawText.length <= MAX_INLINE_CHARS && lines <= MAX_INLINE_LINES) {
      out.push(TextBlock.create({ text: rawText }));
    } else {
      const dir = options.scratchDir ?? join(tmpdir(), "harness-the-ptc");
      mkdirSync(dir, { recursive: true });
      const safeCallId = callId.replace(/[^A-Za-z0-9_-]/g, "_");
      const fileName = `run_code_${safeCallId}.log`;
      const filePath = join(dir, fileName);
      writeFileSync(filePath, rawText, "utf8");

      const bytes = Buffer.byteLength(rawText, "utf8");
      const head = sliceHeadAtLineBoundary(rawText, HEAD_CHARS);
      const tail = sliceTailAtLineBoundary(rawText, TAIL_CHARS);
      const omittedChars = Math.max(0, rawText.length - head.length - tail.length);

      out.push(
        TextBlock.create({
          text: [
            head,
            `\n... [${omittedChars} chars omitted; ${formatBytes(bytes)}, ${lines} lines total. Full output saved to: ${filePath}] ...\n`,
            tail,
          ].join(""),
        }),
      );
    }
  }

  const keptImages = images.slice(0, MAX_INLINE_IMAGES);
  out.push(...keptImages);
  if (images.length > MAX_INLINE_IMAGES) {
    out.push(
      TextBlock.create({
        text: `... [${images.length - MAX_INLINE_IMAGES} additional image(s) omitted; max ${MAX_INLINE_IMAGES} inline images] ...`,
      }),
    );
  }

  return out;
}
