import { inject } from "@harness/di";
import { RpcServerService } from "@harness/rpc";
import { SessionManager } from "@harness/session-manager";
import { StateSyncServerService, SyncedValueHost } from "@harness/state-sync";
import { computed } from "reactivity";
import { SkillsRpcContract, SkillsStateSyncContract, type SkillSummary } from "./contract.ts";
import { SkillsService } from "./index.ts";

export function useSkillsHandlers(): void {
  inject(SessionManager).useSessionSetup(() => {
    const skills = inject(SkillsService);
    const host = new SyncedValueHost<SkillSummary[]>(
      computed(() =>
        skills.discover().map((skill) => ({ name: skill.name, description: skill.description })),
      ),
    );
    inject(StateSyncServerService).useHandlers(SkillsStateSyncContract, {
      skills: () => host,
    });
    inject(RpcServerService).useHandlers(SkillsRpcContract, {
      expand: ({ name, args }) => skills.expand(name, args),
    });
  });
}
