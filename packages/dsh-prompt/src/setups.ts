import { homedir } from "node:os";
import { join } from "node:path";
import { AgentLoop } from "@harness/agent-loop";
import { Context } from "@harness/context";
import { ContextInjectionService } from "@harness/context-injection";
import { CwdService } from "@harness/cwd";
import { defineSetup, inject } from "@harness/di";
import { ModelInput } from "@harness/model-input";
import { DshCompactionService } from "@harness/dsh-compaction";
import { DshFileObservationService } from "@harness/dsh-tools";
import { OsFsPath } from "@harness/fs";
import { HarnessIdentityService } from "@harness/harness-identity";
import { ToolCallBlock } from "@harness/llm";
import { SkillsService } from "@harness/skills";
import { findProjectRoot } from "./instructions.ts";
import { createDshSupplementaryUserMessage, DshPromptService } from "./prompt.ts";

export const useDshSkillRoots = defineSetup(() => {
  const cwdService = inject(CwdService);
  const skills = inject(SkillsService);
  const harnessId = inject(HarnessIdentityService).id;
  const home = homedir();
  const projectRoot = findProjectRoot(cwdService.cwd);
  for (const root of [
    join(home, ".dsh", "skills"),
    join(home, ".agents", "skills"),
    join(projectRoot, ".dsh", "skills"),
    join(projectRoot, ".agents", "skills"),
  ]) {
    skills.useRoot(OsFsPath.create({ harnessId, path: root }));
  }
});

export const useDshFileTouchInstructionHook = defineSetup(() => {
  const fileObs = inject(DshFileObservationService);
  const prompt = inject(DshPromptService);
  fileObs.hooks.fileTouch.use((event, next) => {
    next(event);
    prompt.onFileTouch(event.path);
  });
});

export const useDshRepeatToolReminderHook = defineSetup(() => {
  const loop = inject(AgentLoop);
  const context = inject(Context);
  const prompt = inject(DshPromptService);
  loop.hooks.handleOutput.use(async (input, next) => {
    await next(input);
    for (const block of input.response.message.content) {
      if (block instanceof ToolCallBlock) {
        const reminder = prompt.onToolCall(block.name, block.arguments);
        if (reminder) {
          context.pending.push(
            createDshSupplementaryUserMessage(`<system-reminder>\n${reminder}\n</system-reminder>`),
          );
        }
      }
    }
  });
});

export const useDshRuntimeContextSource = defineSetup(() => {
  const prompt = inject(DshPromptService);
  inject(ContextInjectionService).useSource(
    "dsh:runtime-context",
    () => prompt.buildRuntimeContext(true),
    {
      formatUpdate: () => prompt.buildRuntimeContext(false),
    },
  );
});

export const useDshSkillCatalogSource = defineSetup(() => {
  const prompt = inject(DshPromptService);
  inject(ContextInjectionService).useSource(
    "dsh:skill-catalog",
    () => prompt.buildSkillCatalog(false),
    {
      formatUpdate: () => prompt.buildSkillCatalog(true),
      formatRemoval: () => prompt.buildSkillCatalog(true, true),
    },
  );
});

export const useDshPromptPrepareMessagesHook = defineSetup(() => {
  const prompt = inject(DshPromptService);
  inject(ModelInput).hooks.build.use((history, next) => {
    prompt.onPrepareMessages(history);
    return next();
  });
});

export const useDshCompactionSystemPrompt = defineSetup(() => {
  const prompt = inject(DshPromptService);
  inject(DshCompactionService).hooks.systemPrompt.use(() => prompt.renderSystemPrompt());
});
