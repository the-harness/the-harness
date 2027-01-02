import { AgentLoop } from "@harness/agent-loop";
import { defineSetup, inject } from "@harness/di";
import { ContextOverflowErrorInfo } from "@harness/llm";
import { BuiltinSlashCommand, SlashCommandRegistry } from "@harness/slash-commands";
import { DshCompactionService } from "./index.ts";

export const useDshCompactSlashCommand = defineSetup(() => {
  const compaction = inject(DshCompactionService);
  const command = BuiltinSlashCommand.create({
    name: "compact",
    description: "Compact conversation history into a summary checkpoint",
    execute() {
      void compaction
        .compact({
          reason: "manual",
        })
        .catch(() => {});
      return undefined;
    },
  });
  inject(SlashCommandRegistry).hooks.collect.use((list, next) => [...next(list), command]);
});

export const useDshCompactionHandleErrorHook = defineSetup(() => {
  const compaction = inject(DshCompactionService);
  let overflowRetries = 0;
  inject(AgentLoop).hooks.handleError.use(async ({ error }, next) => {
    if (error instanceof ContextOverflowErrorInfo && overflowRetries < 2) {
      overflowRetries += 1;
      await compaction.compact({
        reason: "overflow",
        retainRatio: 0,
      });
      return;
    }
    overflowRetries = 0;
    return next();
  });
});
