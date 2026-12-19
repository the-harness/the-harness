import { AgentLoop } from "@harness/agent-loop";
import { Context } from "@harness/context";
import { defineSetup, inject } from "@harness/di";
import { ContextOverflowErrorInfo } from "@harness/llm";
import {
  CodexCompactionService,
  type CodexCompactionOptions,
} from "./index.ts";

export const useCodexCompactionConstructMessagesHook = defineSetup(
  (options: CodexCompactionOptions = {}) => {
    const context = inject(Context);
    const compaction = inject(CodexCompactionService);
    inject(AgentLoop).hooks.constructMessages.use(async (input, next) => {
      const { context: ctx, signal } = input;
      const lastIndex = context.length - 1;
      if (!input.readOnly && lastIndex >= 0 && options.maxTokens !== undefined) {
        const activeSize = await compaction.estimateActiveSize(lastIndex);
        if (activeSize >= options.maxTokens) {
          await compaction.compact({ reason: "threshold", throughIndex: lastIndex, signal });
        }
      }
      const nextHandler = await next(input);
      return async (entry) => {
        const slice = await compaction.slices.get(entry.message.id);
        if (slice === undefined) return nextHandler(entry);
        ctx.complete([...slice.systemMessages, ...slice.messages]);
      };
    });
  },
);

export const useCodexCompactionHandleErrorHook = defineSetup(() => {
  const context = inject(Context);
  const compaction = inject(CodexCompactionService);
  inject(AgentLoop).hooks.handleError.use(async ({ error }, next) => {
    if (error instanceof ContextOverflowErrorInfo && context.length > 0) {
      const throughIndex = context.length - 1;
      const compacted = await compaction.compact({ reason: "overflow", throughIndex });
      // Returning without next() makes the agent loop retry; only a compaction that covers the history can help.
      if (compacted !== undefined && compacted.to >= throughIndex) return;
    }
    return next();
  });
});
