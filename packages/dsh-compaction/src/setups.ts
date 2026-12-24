import { AgentLoop } from "@harness/agent-loop";
import { Context } from "@harness/context";
import { defineSetup, inject } from "@harness/di";
import { ContextOverflowErrorInfo } from "@harness/llm";
import { ModelSelectionService } from "@harness/model-selection";
import { BuiltinSlashCommand, SlashCommandRegistry } from "@harness/slash-commands";
import {
  DshCompactionService,
  resolveDshCompactionThreshold,
  type DshCompactionOptions,
} from "./index.ts";

export const useDshCompactSlashCommand = defineSetup((options: DshCompactionOptions = {}) => {
  const compaction = inject(DshCompactionService);
  const command = Object.assign(new BuiltinSlashCommand(), {
    name: "compact",
    description: "Compact conversation history into a summary checkpoint",
    execute() {
      void compaction
        .compact({
          reason: "manual",
          systemPrompt: options.systemPrompt?.(),
        })
        .catch(() => {});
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
      if (!input.readOnly && threshold !== undefined && context.length > 0) {
        const systemPrompt = options.systemPrompt?.();
        const size = await compaction.estimateActiveSize(undefined, { systemPrompt });
        input.signal.throwIfAborted();
        if (size >= threshold) {
          await compaction.compact({
            reason: "threshold",
            thresholdTokens: threshold,
            systemPrompt,
            signal: input.signal,
          });
        }
      }
      const nextHandler = await next(input);
      return async (entry) => {
        const slice = await compaction.slices.get(entry.message.id);
        if (slice === undefined) return nextHandler(entry);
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
        reason: "overflow",
        retainRatio: 0,
        systemPrompt: options.systemPrompt?.(),
      });
      return;
    }
    overflowRetries = 0;
    return next();
  });
});
