import { inject, optionalInject } from "@harness/di";
import { UiChatTranscriptService } from "@harness/chat-transcript/ui";
import { isInlineBlock, UiComposerService } from "@harness/chat-composer/ui";
import { UiChatQueueService } from "@harness/chat-queue/ui";
import type { ContentBlock } from "@harness/llm";
import { watch } from "vue";
import {
  ComposerPromptHistory,
  type ComposerHistoryStep,
} from "./history.ts";

export class UiComposerHistoryService {
  private readonly composer = inject(UiComposerService);
  // Transcript and queue are provided only once the session leaves draft.
  private readonly transcript = optionalInject(UiChatTranscriptService);
  private readonly queues = optionalInject(UiChatQueueService);
  private readonly history = new ComposerPromptHistory();
  private lastApplied: readonly ContentBlock[] | undefined;

  constructor() {
    watch(
      () => this.composer.draft.value,
      () => {
        const inline = this.inlineBlocks();
        if (
          this.lastApplied &&
          inline.length === this.lastApplied.length &&
          inline.every((b, i) => b === this.lastApplied![i])
        ) {
          return;
        }
        this.lastApplied = undefined;
        this.history.observe(inline);
      },
      { flush: "sync" },
    );
  }

  navigateOlder(caret: number): number | null {
    const starting = this.composer.startingMessage.value;
    return this.apply(
      this.history.navigateOlder(this.inlineBlocks(), caret, {
        messages: this.transcript?.messages.value ?? [],
        pending: [...(this.queues?.pending.value ?? []), ...(starting ? [starting] : [])],
        queued: this.queues?.queue.value ?? [],
      }),
    );
  }

  navigateNewer(caret: number): number | null {
    return this.apply(this.history.navigateNewer(this.inlineBlocks(), caret));
  }

  private inlineBlocks(): readonly ContentBlock[] {
    return this.composer.draft.value.filter((block) => isInlineBlock(block));
  }

  private apply(step: ComposerHistoryStep | null): number | null {
    if (step === null) return null;
    const current = this.inlineBlocks();
    if (step.blocks !== current) {
      const attachments = this.composer.draft.value.filter((block) => !isInlineBlock(block));
      this.lastApplied = step.blocks;
      this.composer.draft.value = [...step.blocks, ...attachments];
    }
    return step.caret;
  }
}
