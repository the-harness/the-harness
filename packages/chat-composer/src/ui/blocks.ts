import { canonicalClass } from "@harness/hot";
import { ContentBlock, TextBlock } from "@harness/llm";

// Object replacement character representing one atomic inline block in logical offsets.
export const INLINE_BLOCK_SENTINEL = "\uFFFC";

export function isPlainTextBlock(block: ContentBlock): block is TextBlock {
  return (
    block instanceof TextBlock && canonicalClass(block.constructor) === canonicalClass(TextBlock)
  );
}

export function isInlineBlock(block: ContentBlock): block is TextBlock {
  return block instanceof TextBlock;
}

export function normalizeInlineBlocks(blocks: readonly ContentBlock[]): ContentBlock[] {
  const result: ContentBlock[] = [];
  for (const block of blocks) {
    if (isPlainTextBlock(block)) {
      if (block.text.length === 0) continue;
      const prev = result.at(-1);
      if (prev && isPlainTextBlock(prev)) {
        result[result.length - 1] = TextBlock.create({ text: prev.text + block.text });
      } else {
        result.push(block);
      }
    } else {
      result.push(block);
    }
  }
  return result;
}

export function hasInlineContent(blocks: readonly ContentBlock[]): boolean {
  return blocks.some((block) =>
    isPlainTextBlock(block) ? block.text.trim().length > 0 : isInlineBlock(block),
  );
}

export function getInlineLogicalText(blocks: readonly ContentBlock[]): string {
  let text = "";
  for (const block of blocks) {
    if (isPlainTextBlock(block)) text += block.text;
    else if (isInlineBlock(block)) text += INLINE_BLOCK_SENTINEL;
  }
  return text;
}

export function getInlineLogicalLength(blocks: readonly ContentBlock[]): number {
  let length = 0;
  for (const block of blocks) {
    if (isPlainTextBlock(block)) length += block.text.length;
    else if (isInlineBlock(block)) length += 1;
  }
  return length;
}

export function spliceInlineBlocks(
  blocks: readonly ContentBlock[],
  start: number,
  end: number,
  replacement: readonly ContentBlock[],
): ContentBlock[] {
  const safeStart = Math.max(0, start);
  const safeEnd = Math.max(safeStart, end);
  const before: ContentBlock[] = [];
  const after: ContentBlock[] = [];
  let offset = 0;

  for (const block of blocks) {
    if (!isInlineBlock(block)) continue;
    const len = isPlainTextBlock(block) ? block.text.length : 1;
    const blockStart = offset;
    const blockEnd = offset + len;
    offset = blockEnd;

    if (blockEnd <= safeStart) {
      before.push(block);
    } else if (blockStart >= safeEnd) {
      after.push(block);
    } else if (isPlainTextBlock(block)) {
      if (blockStart < safeStart) {
        before.push(TextBlock.create({ text: block.text.slice(0, safeStart - blockStart) }));
      }
      if (blockEnd > safeEnd) {
        after.push(TextBlock.create({ text: block.text.slice(safeEnd - blockStart) }));
      }
    }
    // Non-plain inline blocks overlapping [safeStart, safeEnd) are replaced atomically.
  }

  return normalizeInlineBlocks([...before, ...replacement, ...after]);
}
