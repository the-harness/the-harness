import { BuiltinSkillsService } from "@harness/builtin-skills";
import { defineSetup, inject } from "@harness/di";
import skillTemplate from "./SKILL.md?raw";

export const useHarnessAssemblySkill = defineSetup(
  (options?: { readonly harnessRepoRoot?: string }) => {
    const repoRoot = options?.harnessRepoRoot ?? "<HARNESS_REPO_ROOT>";
    const content = skillTemplate.replaceAll("{{HARNESS_REPO_ROOT}}", repoRoot);
    inject(BuiltinSkillsService).useSkill("harness-assembly", { "SKILL.md": content });
  },
);
