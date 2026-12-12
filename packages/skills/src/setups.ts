import { defineSetup, inject } from "@harness/di";
import { RpcServerService } from "@harness/rpc";
import { SessionManager } from "@harness/session-manager";
import { StateSyncServerService, SyncedValueHost } from "@harness/state-sync";
import { computed } from "reactivity";
import { SkillsRpcContract, SkillsStateSyncContract, type SkillSummary } from "./contract.ts";
import { SkillsService } from "./index.ts";

export const useSkillsStateSyncHandlers = defineSetup(() => {
  inject(SessionManager).hooks.setup.use((_, next) => {
    const skills = inject(SkillsService);
    const host = new SyncedValueHost<SkillSummary[]>(
      computed(() =>
        skills.discover().map((skill) => ({ name: skill.name, description: skill.description })),
      ),
    );
    inject(StateSyncServerService).useHandlers(SkillsStateSyncContract, {
      skills: () => host,
    });
    next();
  });
});

export const useSkillsRpcHandlers = defineSetup(() => {
  inject(SessionManager).hooks.setup.use((_, next) => {
    const skills = inject(SkillsService);
    inject(RpcServerService).useHandlers(SkillsRpcContract, {
      expand: ({ name, args }) => skills.expand(name, args),
    });
    next();
  });
});
