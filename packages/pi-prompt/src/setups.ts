import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { AgentsMdService } from "@harness/agents-md";
import { defineSetup, inject } from "@harness/di";
import { ModelInput } from "@harness/model-input";
import { OsFsPath } from "@harness/fs";
import { HarnessIdentityService } from "@harness/harness-identity";
import { PiCompactionService } from "@harness/pi-compaction";
import { ProjectSkillSource, SkillsService, UserSkillSource } from "@harness/skills";
import { PiPromptService } from "./prompt.ts";

export const usePiAgentsMdSearchDir = defineSetup(() => {
  inject(AgentsMdService).useSearchDir(join(homedir(), ".pi", "agent"));
});

export const usePiUserSkillsRoot = defineSetup(() => {
  const harnessId = inject(HarnessIdentityService).id;
  const directory = OsFsPath.create({ harnessId, path: join(homedir(), ".pi", "agent", "skills") });
  inject(SkillsService).hooks.roots.use((_, next) => [
    { directory, source: UserSkillSource.create() },
    ...next(),
  ]);
});

export const usePiProjectSkillsRoot = defineSetup(() => {
  const harnessId = inject(HarnessIdentityService).id;
  inject(SkillsService).hooks.roots.use((targetCwd, next) => [
    {
      directory: OsFsPath.create({ harnessId, path: join(resolve(targetCwd.path), ".pi", "skills") }),
      source: ProjectSkillSource.create(),
    },
    ...next(),
  ]);
});

export const usePiPromptPrepareMessagesHook = defineSetup(() => {
  const prompt = inject(PiPromptService);
  inject(ModelInput).hooks.build.use((history, next) =>
    prompt.onPrepareMessages(history, next),
  );
});

export const usePiLegacyPromptCompactionFilterHook = defineSetup(() => {
  const prompt = inject(PiPromptService);
  inject(PiCompactionService).hooks.compact.use((input, next) => prompt.onCompact(input, next));
});

export const usePiCompactionBudgetHook = defineSetup(() => {
  const prompt = inject(PiPromptService);
  inject(PiCompactionService).hooks.maxTokens.use(() => prompt.resolveCompactionBudget());
});
