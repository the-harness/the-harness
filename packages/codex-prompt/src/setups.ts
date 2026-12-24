import { homedir } from "node:os";
import { join } from "node:path";
import { AgentLoop } from "@harness/agent-loop";
import { AgentsMdService } from "@harness/agents-md";
import { ContextInjectionService } from "@harness/context-injection";
import { defineSetup, inject } from "@harness/di";
import { OsFsPath } from "@harness/fs";
import { HarnessIdentityService } from "@harness/harness-identity";
import { SkillsService, UserSkillSource } from "@harness/skills";
import { CodexPromptService } from "./prompt.ts";

export const useCodexAgentsMdSearchDir = defineSetup(() => {
  inject(AgentsMdService).useSearchDir(join(homedir(), ".codex"));
});

export const useCodexUserSkillsRoot = defineSetup(() => {
  const harnessId = inject(HarnessIdentityService).id;
  const directory = OsFsPath.create({ harnessId, path: join(homedir(), ".codex", "skills") });
  inject(SkillsService).hooks.roots.use((_, next) => [
    { directory, source: UserSkillSource.create() },
    ...next(),
  ]);
});

export const useCodexAgentsMdContextSource = defineSetup(() => {
  const prompt = inject(CodexPromptService);
  inject(ContextInjectionService).useSource(
    "codex:fragment:agents_md",
    () => prompt.buildAgentsMdFragment("first"),
    {
      formatUpdate: () => prompt.buildAgentsMdFragment("replacement")!,
      formatRemoval: () => prompt.buildAgentsMdFragment("removal")!,
    },
  );
});

export const useCodexEnvironmentContextSource = defineSetup(() => {
  const prompt = inject(CodexPromptService);
  inject(ContextInjectionService).useSource("codex:fragment:environment_context", () =>
    prompt.buildEnvironmentContextFragment(),
  );
});

export const useCodexPromptPrepareMessagesHook = defineSetup(() => {
  const prompt = inject(CodexPromptService);
  inject(AgentLoop).hooks.prepareMessages.use((history, next) =>
    prompt.onPrepareMessages(history, next),
  );
});
