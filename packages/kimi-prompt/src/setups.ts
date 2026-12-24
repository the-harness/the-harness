import { homedir } from "node:os";
import { join } from "node:path";
import { AgentLoop } from "@harness/agent-loop";
import { Context } from "@harness/context";
import { ContextInjectionService } from "@harness/context-injection";
import { defineSetup, inject, optionalInject } from "@harness/di";
import { OsFsPath } from "@harness/fs";
import { HarnessIdentityService } from "@harness/harness-identity";
import { ProjectSkillSource, SkillsService, UserSkillSource } from "@harness/skills";
import { findProjectRoot, KIMI_BRAND_HOME } from "./promptContext.ts";
import { KIMI_PROMPT_SECTION_ID, KimiPromptService } from "./service.ts";

export const useKimiUserSkillsRoot = defineSetup(() => {
  const skills = optionalInject(SkillsService);
  const identity = optionalInject(HarnessIdentityService);
  if (skills === undefined || identity === undefined) return;
  const brandHome = join(homedir(), KIMI_BRAND_HOME);
  skills.hooks.roots.use((_, next) => [
    {
      directory: OsFsPath.create({ harnessId: identity.id, path: join(brandHome, "skills") }),
      source: UserSkillSource.create(),
    },
    ...next(),
  ]);
});

export const useKimiProjectSkillsRoots = defineSetup(() => {
  const skills = optionalInject(SkillsService);
  const identity = optionalInject(HarnessIdentityService);
  if (skills === undefined || identity === undefined) return;
  const harnessId = identity.id;
  skills.hooks.roots.use((targetCwd, next) => {
    const targetProjectRoot = findProjectRoot(targetCwd.path);
    return [
      {
        directory: OsFsPath.create({
          harnessId,
          path: join(targetProjectRoot, ".agents", "skills"),
        }),
        source: ProjectSkillSource.create(),
      },
      {
        directory: OsFsPath.create({
          harnessId,
          path: join(targetProjectRoot, KIMI_BRAND_HOME, "skills"),
        }),
        source: ProjectSkillSource.create(),
      },
      ...next(),
    ];
  });
});

export const useKimiSystemPromptSource = defineSetup(() => {
  const prompt = inject(KimiPromptService);
  inject(ContextInjectionService).useSource(KIMI_PROMPT_SECTION_ID, () =>
    prompt.buildPromptMessage(),
  );
});

export const useKimiPromptRemindersHook = defineSetup(() => {
  const loop = inject(AgentLoop);
  const context = inject(Context);
  const prompt = inject(KimiPromptService);
  loop.hooks.prepareMessages.use((history, next) => {
    const injected = prompt.collectReminders(history);
    if (injected.length > 0) {
      context.pending.push(...injected);
    }
    return next();
  });
});
