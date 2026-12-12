import { AgentLoop } from "@harness/agent-loop";
import { Context } from "@harness/context";
import { defineSetup, inject } from "@harness/di";
import { ContextOverflowErrorInfo } from "@harness/llm";
import {
  CodexCompactionService,
  CodexCompactionSliceField,
  type CodexCompactionOptions,
} from "./index.ts";

export const useCodexCompactionConstructMessagesHook = defineSetup(
  (options: CodexCompactionOptions = {}) => {
    const context = inject(Context);
    const compaction = inject(CodexCompactionService);
    inject(AgentLoop).hooks.constructMessages.use(async (input, next) => {
      const { context: ctx, signal } = input;
      const lastIndex = context.pending.index - 1;
      if (lastIndex >= 0 && options.maxTokens !== undefined) {
        const activeSize = await compaction.estimateActiveSize(lastIndex);
        if (activeSize >= options.maxTokens) {
          await compaction.compact({ reason: "threshold", throughIndex: lastIndex, signal });
        }
      }
      const nextHandler = await next(input);
      return async (batch) => {
        const slice = batch.meta.get(CodexCompactionSliceField);
        if (slice === undefined) return nextHandler(batch);
        ctx.complete([...slice.systemMessages, ...slice.messages]);
      };
    });
  },
);

export const useCodexCompactionHandleErrorHook = defineSetup(() => {
  const context = inject(Context);
  const compaction = inject(CodexCompactionService);
  inject(AgentLoop).hooks.handleError.use(async ({ error }, next) => {
    if (error instanceof ContextOverflowErrorInfo && context.pending.index > 0) {
      const throughIndex = context.pending.index - 1;
      const compacted = await compaction.compact({ reason: "overflow", throughIndex });
      // Returning without next() makes the agent loop retry; only a compaction that covers the history can help.
      if (compacted !== undefined && compacted.to >= throughIndex) return;
    }
    return next();
  });
});
