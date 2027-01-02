import { CurrentScope, defineSetup, inject, optionalInject } from "@harness/di";
import { FsService } from "@harness/fs";
import { HarnessIdentityService } from "@harness/harness-identity";
import { BuiltinSkillSource, SkillsService } from "@harness/skills";
import { createSkillFsProvider } from "./fs-provider.ts";
import { BuiltinSkillsService, SkillFsPath } from "./index.ts";

export const useBuiltinSkillsProvider = defineSetup(() => {
  const scope = optionalInject(CurrentScope)?.id;
  inject(FsService).useProvider(createSkillFsProvider(inject(BuiltinSkillsService), scope));
});

export const useBuiltinSkillsRoot = defineSetup(() => {
  const identity = inject(HarnessIdentityService);
  const scope = optionalInject(CurrentScope)?.id;
  inject(SkillsService).hooks.roots.use((_, next) => [
    {
      directory: SkillFsPath.create({
        skill: "",
        path: "",
        harnessId: identity.id,
        ...(scope !== undefined ? { scope } : {}),
      }),
      source: BuiltinSkillSource.create(),
    },
    ...next(),
  ]);
});
