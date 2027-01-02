import { AgentLoop } from "@harness/agent-loop";
import { Context } from "@harness/context";
import { defineSetup, inject } from "@harness/di";
import { ContextOverflowErrorInfo } from "@harness/llm";
import { CodexCompactionService } from "./index.ts";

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
