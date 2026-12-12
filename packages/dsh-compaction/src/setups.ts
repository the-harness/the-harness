import { AgentLoop } from "@harness/agent-loop";
import { Context } from "@harness/context";
import { defineSetup, inject } from "@harness/di";
import { ContextOverflowErrorInfo } from "@harness/llm";
import { ModelSelectionService } from "@harness/model-selection";
import { BuiltinSlashCommand, SlashCommandRegistry } from "@harness/slash-commands";
import {
  DshCompactionService,
  DshCompactionSliceField,
  resolveDshCompactionThreshold,
  type DshCompactionOptions,
} from "./index.ts";

export const useDshCompactSlashCommand = defineSetup((options: DshCompactionOptions = {}) => {
  const compaction = inject(DshCompactionService);
  const modelSelection = inject(ModelSelectionService);
  const command = Object.assign(new BuiltinSlashCommand(), {
    name: "compact",
    description: "Compact conversation history into a summary checkpoint",
    execute() {
      const threshold = options.maxTokens?.() ?? resolveDshCompactionThreshold(modelSelection);
      void compaction.compact({
        thresholdTokens: threshold,
        systemPrompt: options.systemPrompt?.(),
      });
      return undefined;
    },
  });
  inject(SlashCommandRegistry).hooks.collect.use((list, next) => [...next(list), command]);
});

export const useDshCompactionConstructMessagesHook = defineSetup(
  (options: DshCompactionOptions = {}) => {
    const context = inject(Context);
    const compaction = inject(DshCompactionService);
    const modelSelection = inject(ModelSelectionService);
    inject(AgentLoop).hooks.constructMessages.use(async (input, next) => {
      const { context: ctx } = input;
      const threshold = options.maxTokens?.() ?? resolveDshCompactionThreshold(modelSelection);
      if (threshold !== undefined && context.pending.index > 0) {
        const size = await compaction.estimateActiveSize();
        if (size >= threshold) {
          await compaction.compact({
            thresholdTokens: threshold,
            systemPrompt: options.systemPrompt?.(),
          });
        }
      }
      const nextHandler = await next(input);
      return async (batch) => {
        const slice = batch.meta.get(DshCompactionSliceField);
        if (slice === undefined) return nextHandler(batch);
        ctx.complete(slice.messages);
      };
    });
  },
);

export const useDshCompactionHandleErrorHook = defineSetup((options: DshCompactionOptions = {}) => {
  const compaction = inject(DshCompactionService);
  let overflowRetries = 0;
  inject(AgentLoop).hooks.handleError.use(async ({ error }, next) => {
    if (error instanceof ContextOverflowErrorInfo && overflowRetries < 2) {
      overflowRetries += 1;
      await compaction.compact({
        retainRatio: 0,
        systemPrompt: options.systemPrompt?.(),
      });
      return;
    }
    overflowRetries = 0;
    return next();
  });
});
