import { AgentLoop } from "@harness/agent-loop";
import { Context } from "@harness/context";
import { defineSetup, inject } from "@harness/di";
import { ContextOverflowErrorInfo } from "@harness/llm";
import { PiCompactionService } from "./index.ts";

export const useCompactionHandleErrorHook = defineSetup(() => {
  const compaction = inject(PiCompactionService);
  const context = inject(Context);

  inject(AgentLoop).hooks.handleError.use(async ({ error }, next) => {
    if (!compaction.autoEnabled || !(error instanceof ContextOverflowErrorInfo)) {
      return next();
    }
    const targetIndex = context.length - 1;
    const slice = await compaction.latestSlice();
    const startIndex = slice !== undefined ? slice.to + 1 : 0;
    if (targetIndex < startIndex) {
      return next();
    }
    const compacted = await compaction
      .compact(targetIndex, { reason: "overflow" })
      .catch(() => undefined);
    if (compacted === undefined || compacted.to < targetIndex) {
      return next();
    }
  });
});
