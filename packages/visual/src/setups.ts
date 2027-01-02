import { useAccessGuard } from "@harness/access";
import { BuiltinSkillsService } from "@harness/builtin-skills";
import { defineSetup, inject, optionalInject, useServices, useSetup } from "@harness/di";
import { RpcServerService } from "@harness/rpc";
import { SessionReadCapability } from "@harness/session-manager/access";
import { SessionRuntimeManager } from "@harness/session-runtime";
import { VisualRpcContract } from "./contract.ts";
import { VisualService } from "./index.ts";
import visualizeSkillContent from "./SKILL.md?raw";

export const useVisualRpcHandlers = defineSetup(() => {
  inject(SessionRuntimeManager).hooks.setup.use((_, next) => {
    useServices([VisualService]);
    useSetup(() => {
      const visual = inject(VisualService);
      useAccessGuard([VisualRpcContract.endpoints.readFile.route], (a) =>
        a.can(SessionReadCapability.create()),
      );
      inject(RpcServerService).useHandlers(VisualRpcContract, {
        readFile: ({ path }, { signal }) => visual.readFile(path, signal),
      });
    });
    next();
  });
});

export const useVisualSkill = defineSetup(() => {
  optionalInject(BuiltinSkillsService)?.useSkill("visualize", { "SKILL.md": visualizeSkillContent });
});
