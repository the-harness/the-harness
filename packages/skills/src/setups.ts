import { useAccessGuard, useRequestAccess } from "@harness/access";
import { defineSetup, inject, useSetup } from "@harness/di";
import { RpcServerService } from "@harness/rpc";
import { SessionManager } from "@harness/session-manager";
import {
  SessionPromptCapability,
  SessionReadCapability,
} from "@harness/session-manager/access";
import { StateSyncServerService, SyncedValueHost } from "@harness/state-sync";
import { computed } from "reactivity";
import { SkillsRpcContract, SkillsStateSyncContract, type SkillSummary } from "./contract.ts";
import { SkillsService } from "./index.ts";

export const useSkillsStateSyncHandlers = defineSetup(() => {
  inject(SessionManager).hooks.setup.use((_, next) => {
    useSetup(() => {
      const skills = inject(SkillsService);
      const requestAccess = useRequestAccess();
      const host = new SyncedValueHost<SkillSummary[]>(
        computed(() =>
          skills.current.value.map((skill) => ({
            name: skill.name,
            description: skill.description,
          })),
        ),
      );
      useAccessGuard(SkillsStateSyncContract.endpoints.skills.readRoute, (a) =>
        a.can(SessionReadCapability.create()),
      );
      inject(StateSyncServerService).useHandlers(SkillsStateSyncContract, {
        skills: ({ meta }) =>
          requestAccess(meta).can(SessionPromptCapability.create()) ? host : [],
      });
    });
    next();
  });
});

export const useSkillsRpcHandlers = defineSetup(() => {
  inject(SessionManager).hooks.setup.use((_, next) => {
    useSetup(() => {
      const skills = inject(SkillsService);
      useAccessGuard(SkillsRpcContract.endpoints.expand.route, (a) =>
        a.can(SessionPromptCapability.create()),
      );
      inject(RpcServerService).useHandlers(SkillsRpcContract, {
        expand: ({ name, args }) => skills.expand(name, args),
      });
    });
    next();
  });
});
