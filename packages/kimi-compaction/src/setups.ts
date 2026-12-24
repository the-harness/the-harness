import { AgentLoop } from "@harness/agent-loop";
import { Context } from "@harness/context";
import { defineSetup, inject, optionalInject } from "@harness/di";
import { ContextOverflowErrorInfo } from "@harness/llm";
import { BuiltinSlashCommand, SlashCommandRegistry } from "@harness/slash-commands";
import { KimiCompactionService } from "./service.ts";

export const useKimiCompactSlashCommand = defineSetup(() => {
  const slashCommands = optionalInject(SlashCommandRegistry);
  if (slashCommands === undefined) return;
  const compaction = inject(KimiCompactionService);
  const compactCommand = Object.assign(new BuiltinSlashCommand(), {
    name: "compact",
    description: "Compact conversation history",
    execute: () => {
      void compaction.compact(undefined, { reason: "manual" }).catch(() => {});
    },
  });
  slashCommands.hooks.collect.use((list, next) => [...next(list), compactCommand]);
});

export const useKimiCompactionHandleOutputHook = defineSetup(() => {
  const compaction = inject(KimiCompactionService);
  inject(AgentLoop).hooks.handleOutput.use(async (_input, next) => {
    compaction.consecutiveOverflowRecoveries = 0;
    await next();
    if (!compaction.checkAfterStep) return;
    const activeSize = await compaction.estimateActiveSize();
    if (compaction.shouldCompact(activeSize)) {
      void compaction.compact(undefined, { reason: "threshold" });
    }
  });
});

export const useKimiCompactionConstructMessagesHook = defineSetup(() => {
  const context = inject(Context);
  const compaction = inject(KimiCompactionService);
  inject(AgentLoop).hooks.constructMessages.use(async (input, next) => {
    const { context: ctx, signal } = input;
    if (!input.readOnly) {
      await compaction.settle(signal);
      signal.throwIfAborted();
      const lastIndex = context.length - 1;
      if (lastIndex > 0) {
        const activeSize = await compaction.estimateActiveSize(lastIndex);
        if (compaction.shouldCompact(activeSize)) {
          await compaction.compact(undefined, { reason: "threshold", signal });
        }
      }
    }
    const nextHandler = await next(input);
    return async (entry) => {
      const slice = await compaction.slices.get(entry.message.id);
      if (slice === undefined) return nextHandler(entry);
      ctx.complete([...slice.systemMessages, ...slice.messages]);
    };
  });
});

export const useKimiCompactionHandleErrorHook = defineSetup(() => {
  const context = inject(Context);
  const compaction = inject(KimiCompactionService);
  inject(AgentLoop).hooks.handleError.use(async ({ error }, next) => {
    if (!(error instanceof ContextOverflowErrorInfo)) return next();
    compaction.consecutiveOverflowRecoveries += 1;
    if (
      compaction.consecutiveOverflowRecoveries > compaction.config.maxOverflowCompactionAttempts
    ) {
      throw new Error(
        `Compaction failed to bring the context under the model window after ${String(
          compaction.config.maxOverflowCompactionAttempts,
        )} attempts.`,
      );
    }
    const targetIndex = context.length - 1;
    const slice = await compaction.latestSlice();
    const startIndex = slice !== undefined ? slice.to + 1 : 0;
    if (targetIndex < startIndex) return next();
    const compacted = await compaction
      .compact(targetIndex, { reason: "overflow" })
      .catch(() => undefined);
    if (compacted === undefined || compacted.to < targetIndex) return next();
  });
});
