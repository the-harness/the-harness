import { inject } from "@harness/di";
import { UiChatTranscriptService } from "@harness/chat-transcript/ui";
import { getDraftText, UiComposerService, withDraftText } from "@harness/chat-composer/ui";
import { UiChatQueueService } from "@harness/chat-queue/ui";
import { watch } from "vue";
import { ComposerPromptHistory, type ComposerHistoryStep } from "./history.ts";

export class UiComposerHistoryService {
  readonly #transcript = inject(UiChatTranscriptService);
  readonly #composer = inject(UiComposerService);
  readonly #queues = inject(UiChatQueueService);
  readonly #history = new ComposerPromptHistory();

  constructor() {
    watch(
      () => getDraftText(this.#composer.draft.value),
      (text) => this.#history.observe(text),
      { flush: "sync" },
    );
  }

  navigateOlder(caret: number): number | null {
    const text = getDraftText(this.#composer.draft.value);
    return this.#apply(
      this.#history.navigateOlder(text, caret, {
        messages: this.#transcript.messages.value,
        pending: this.#queues.pending.value,
        queued: this.#queues.queue.value,
      }),
    );
  }

  navigateNewer(caret: number): number | null {
    return this.#apply(this.#history.navigateNewer(getDraftText(this.#composer.draft.value), caret));
  }

  #apply(step: ComposerHistoryStep | null): number | null {
    if (step === null) return null;
    const current = getDraftText(this.#composer.draft.value);
    if (step.text !== current) {
      this.#composer.draft.value = withDraftText(this.#composer.draft.value, step.text);
    }
    return step.caret;
  }
}
