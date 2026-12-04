import { AgentLoop } from "@harness/agent-loop";
import { Context } from "@harness/context";
import { inject } from "@harness/di";
import { isContextOverflowError, KimiCompactionService, KimiCompactionSliceField } from "./service.ts";

/**
 * 把 Kimi 压缩接入主循环：请求前按阈值压缩并在 blockRatio 上等待后台压缩，
 * 每步结束后（trigger 与 block 不一致时）提前压缩，上下文溢出时压缩并重试。
 */
export function useKimiCompaction(): void {
  const context = inject(Context);
  const loop = inject(AgentLoop);
  const compaction = inject(KimiCompactionService);

  let consecutiveOverflowRecoveries = 0;

  loop.hooks.handleOutput.use(async (_input, next) => {
    consecutiveOverflowRecoveries = 0;
    await next();
    if (!compaction.checkAfterStep) return;
    const activeSize = await compaction.estimateActiveSize();
    if (compaction.shouldCompact(activeSize)) {
      void compaction.compact(undefined, { reason: "threshold" });
    }
  });

  loop.hooks.readBatch.use(({ batch, messages }, next) => {
    const slice = batch.meta.get(KimiCompactionSliceField);
    if (slice !== undefined) {
      messages.unshift(...slice.systemMessages, ...slice.messages);
      return false;
    }
    return next();
  });

  loop.hooks.transformContext.use(async (_input, next) => {
    await compaction.settle();
    const lastIndex = context.batchCount - 1;
    if (lastIndex > 0) {
      const activeSize = await compaction.estimateActiveSize(lastIndex);
      if (compaction.shouldCompact(activeSize)) {
        await compaction.compact(undefined, { reason: "threshold" });
      }
    }
    return next();
  });

  loop.hooks.handleError.use(async (error, next) => {
    const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
    if (!isContextOverflowError(message)) return next();
    consecutiveOverflowRecoveries += 1;
    if (consecutiveOverflowRecoveries > compaction.config.maxOverflowCompactionAttempts) {
      throw new Error(
        `Compaction failed to bring the context under the model window after ${String(
          compaction.config.maxOverflowCompactionAttempts,
        )} attempts.`,
      );
    }
    const targetIndex = context.batchCount - 1;
    const slice = await compaction.latestSlice();
    const startIndex = slice !== undefined ? slice.to + 1 : 0;
    if (targetIndex < startIndex) return next();
    const compacted = await compaction
      .compact(targetIndex, { reason: "overflow" })
      .catch(() => undefined);
    if (compacted === undefined || compacted.to < targetIndex) return next();
  });
}
