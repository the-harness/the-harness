import {
  getInlineLogicalLength,
  getInlineLogicalText,
  hasInlineContent,
  isInlineBlock,
} from "@harness/chat-composer/ui";
import { ContentBlock, UserMessage, type Message } from "@harness/llm";

const COMPOSER_HISTORY_LIMIT = 100;

export interface ComposerHistoryStep {
  readonly blocks: readonly ContentBlock[];
  readonly caret: number;
}

export interface ComposerPromptSource {
  readonly messages: readonly Message[];
  readonly pending: readonly UserMessage[];
  readonly queued: readonly UserMessage[];
}

function sameInlineBlocks(
  a: readonly ContentBlock[],
  b: readonly ContentBlock[],
): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  return a.every(
    (block, i) =>
      block === b[i] ||
      JSON.stringify(ContentBlock.serialize(block)) === JSON.stringify(ContentBlock.serialize(b[i]!)),
  );
}

function collectPrompts(source: ComposerPromptSource): (readonly ContentBlock[])[] {
  const prompts: (readonly ContentBlock[])[] = [];
  const push = (content: readonly ContentBlock[]) => {
    const inline = content.filter((block) => isInlineBlock(block));
    if (!hasInlineContent(inline)) return;
    const prev = prompts.at(-1);
    if (prev && sameInlineBlocks(prev, inline)) return;
    prompts.push(inline);
  };
  for (const message of source.messages) {
    if (message instanceof UserMessage) push(message.content);
  }
  for (const message of source.pending) push(message.content);
  for (const message of source.queued) push(message.content);
  return prompts.slice(-COMPOSER_HISTORY_LIMIT);
}

export class ComposerPromptHistory {
  private prompts: readonly (readonly ContentBlock[])[] = [];
  private index = -1;
  private saved: ComposerHistoryStep | null = null;

  navigateOlder(
    blocks: readonly ContentBlock[],
    caret: number,
    source: ComposerPromptSource,
  ): ComposerHistoryStep | null {
    const logical = getInlineLogicalText(blocks);
    if (logical.slice(0, caret).includes("\n")) return null;
    if (this.index < 0) {
      if (caret > 0) return { blocks, caret: 0 };
      const prompts = collectPrompts(source);
      if (prompts.length === 0) return null;
      this.prompts = prompts;
      this.saved = { blocks, caret };
      this.index = prompts.length - 1;
      return { blocks: prompts[this.index]!, caret: 0 };
    }
    if (this.index === 0) return { blocks, caret };
    this.index -= 1;
    return { blocks: this.prompts[this.index]!, caret: 0 };
  }

  navigateNewer(blocks: readonly ContentBlock[], caret: number): ComposerHistoryStep | null {
    const logical = getInlineLogicalText(blocks);
    if (logical.slice(caret).includes("\n")) return null;
    if (this.index < 0) return null;
    if (this.index < this.prompts.length - 1) {
      this.index += 1;
      const next = this.prompts[this.index]!;
      return { blocks: next, caret: getInlineLogicalLength(next) };
    }
    const saved = this.saved;
    this.reset();
    return saved ?? { blocks, caret };
  }

  observe(blocks: readonly ContentBlock[]): void {
    if (this.index < 0) return;
    if (blocks !== this.prompts[this.index]) this.reset();
  }

  private reset(): void {
    this.prompts = [];
    this.index = -1;
    this.saved = null;
  }
}
