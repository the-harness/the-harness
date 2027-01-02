import { BuiltinSkillsService } from "@harness/builtin-skills";
import { defineSetup, optionalInject } from "@harness/di";
import skillTemplate from "./SKILL.md?raw";

export const useHarnessAssemblySkill = defineSetup(
  (options?: { readonly harnessRepoRoot?: string }) => {
    const repoRoot = options?.harnessRepoRoot ?? "<HARNESS_REPO_ROOT>";
    const content = skillTemplate.replaceAll("{{HARNESS_REPO_ROOT}}", repoRoot);
    optionalInject(BuiltinSkillsService)?.useSkill("harness-assembly", { "SKILL.md": content });
  },
);
