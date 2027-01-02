import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Context } from "@harness/context";
import { inject } from "@harness/di";
import { ImageBlock, TextBlock, type ContentBlock } from "@harness/llm";

export const DEFAULT_MAX_INLINE_TOKENS = 12500;
const CHARS_PER_TOKEN = 4;
const IMAGE_FIXED_TOKENS = 1024;
const GAP_MARKER = "\n\n[...]\n\n";

export interface SpillRef {
  readonly locator: string;
  readonly retrievalHint: string;
}

export class DshSpillService {
  private readonly sessionId = inject(Context).id;
  private readonly dir: string;
  private counter = 0;

  readonly maxInlineTokens: number;

  constructor(maxInlineTokens = DEFAULT_MAX_INLINE_TOKENS) {
    this.maxInlineTokens = maxInlineTokens;
    this.dir = join(tmpdir(), "dsh-spill", this.sessionId);
  }

  saveText(suggestedName: string, text: string): SpillRef {
    mkdirSync(this.dir, { recursive: true });
    this.counter += 1;
    const safeName = suggestedName.replace(/[^a-zA-Z0-9._-]/g, "_");
    const filePath = join(this.dir, `${this.counter}-${safeName}`);
    writeFileSync(filePath, text, "utf8");
    return {
      locator: filePath,
      retrievalHint: "Use read with offset/limit, or grep this path to search within it.",
    };
  }

  apply(toolName: string, content: readonly ContentBlock[]): readonly ContentBlock[] {
    if (content.length === 0) return content;
    const totalTokens = estimateBlocksTokens(content);
    if (totalTokens <= this.maxInlineTokens) return content;

    try {
      const full = renderFullText(content);
      const ref = this.saveText(`${toolName}.txt`, full);
      const retained = retainHeadAndTail(content, this.maxInlineTokens);
      const omittedBytes = Math.max(0, Buffer.byteLength(full, "utf8") - retained.retainedBytes);
      const notice = formatSpillNotice(omittedBytes, retained.omittedImages, ref);

      const merged = mergeTextBlocks([
        ...retained.blocks,
        TextBlock.create({
          text: retained.blocks.length > 0 ? `\n\n${notice}` : notice,
        }),
      ]);
      return merged;
    } catch {
      return content;
    }
  }
}

export function formatSpillNotice(
  omittedBytes: number,
  omittedImages: number,
  ref: SpillRef,
): string {
  const imagePart = omittedImages > 0 ? ` Omitted ${omittedImages} images.` : "";
  return `(Omitted ${omittedBytes} bytes.${imagePart} Full formatted result stored at: ${ref.locator}. ${ref.retrievalHint})`;
}

function estimateTextTokens(text: string): number {
  return Math.ceil(text.length / CHARS_PER_TOKEN);
}

function estimateBlocksTokens(blocks: readonly ContentBlock[]): number {
  let total = 0;
  for (const block of blocks) {
    if (block instanceof TextBlock) {
      total += estimateTextTokens(block.text);
    } else if (block instanceof ImageBlock) {
      total += IMAGE_FIXED_TOKENS;
    }
  }
  return total;
}

function renderFullText(blocks: readonly ContentBlock[]): string {
  const parts: string[] = [];
  for (const block of blocks) {
    if (block instanceof TextBlock) {
      parts.push(block.text);
    } else if (block instanceof ImageBlock) {
      parts.push(`\n[Image: ${block.mimeType}. Use read_image to view it.]\n`);
    }
  }
  return parts.join("");
}

function retainHeadAndTail(
  blocks: readonly ContentBlock[],
  budgetTokens: number,
): {
  readonly blocks: ContentBlock[];
  readonly retainedBytes: number;
  readonly omittedImages: number;
} {
  const fullText = blocks
    .filter((b): b is TextBlock => b instanceof TextBlock)
    .map((b) => b.text)
    .join("");
  const totalImages = blocks.filter((b) => b instanceof ImageBlock).length;
  const maxChars = Math.max(0, (budgetTokens - 200) * CHARS_PER_TOKEN);
  const headChars = Math.ceil(maxChars / 2);
  const tailChars = Math.floor(maxChars / 2);

  if (fullText.length <= headChars + tailChars) {
    return {
      blocks: [...blocks],
      retainedBytes: Buffer.byteLength(fullText, "utf8"),
      omittedImages: 0,
    };
  }

  const head = fullText.slice(0, headChars);
  const tail = tailChars > 0 ? fullText.slice(fullText.length - tailChars) : "";
  const combined = `${head}${GAP_MARKER}${tail}`;
  return {
    blocks: [TextBlock.create({ text: combined })],
    retainedBytes: Buffer.byteLength(head, "utf8") + Buffer.byteLength(tail, "utf8"),
    omittedImages: totalImages,
  };
}

function mergeTextBlocks(blocks: readonly ContentBlock[]): ContentBlock[] {
  const result: ContentBlock[] = [];
  for (const block of blocks) {
    const prev = result.at(-1);
    if (block instanceof TextBlock && prev instanceof TextBlock) {
      result[result.length - 1] = TextBlock.create({ text: `${prev.text}${block.text}` });
    } else {
      result.push(block);
    }
  }
  return result;
}
