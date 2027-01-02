import { inject } from "@harness/di";
import type { Message } from "@harness/llm";
import { ModelInput } from "@harness/model-input";
import { KimiCompactionService } from "./service.ts";

export class KimiModelInput extends ModelInput {
  private readonly compaction = inject(KimiCompactionService);

  protected override async load(signal: AbortSignal): Promise<Message[]> {
    await this.compaction.settle(signal);
    signal.throwIfAborted();
    if (this.context.length > 1) {
      const activeSize = await this.compaction.estimateActiveSize();
      if (this.compaction.shouldCompact(activeSize)) {
        await this.compaction.compact(undefined, { reason: "threshold", signal });
      }
    }
    return this.compaction.activeMessages();
  }
}
