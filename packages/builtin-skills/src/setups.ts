import { defineSetup, inject } from "@harness/di";
import { FsService } from "@harness/fs";
import { HarnessIdentityService } from "@harness/harness-identity";
import { BuiltinSkillSource, SkillsService } from "@harness/skills";
import { createSkillFsProvider } from "./fs-provider.ts";
import { BuiltinSkillsService, SkillFsPath } from "./index.ts";

export const useBuiltinSkillsProvider = defineSetup(() => {
  inject(FsService).useProvider(createSkillFsProvider(inject(BuiltinSkillsService)));
});

export const useBuiltinSkillsRoot = defineSetup(() => {
  const identity = inject(HarnessIdentityService);
  inject(SkillsService).hooks.roots.use((_, next) => [
    {
      directory: SkillFsPath.create({ skill: "", path: "", harnessId: identity.id }),
      source: BuiltinSkillSource.create(),
    },
    ...next(),
  ]);
});
