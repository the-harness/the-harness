import { inject } from "@harness/di";
import { RpcClientService } from "@harness/rpc";
import { StateSyncClientService } from "@harness/state-sync";
import { computed, type ComputedRef } from "vue";
import { SkillsRpcContract, SkillsStateSyncContract, type SkillSummary } from "../contract.ts";

export type { SkillSummary };

export class UiSkillsService {
  readonly skills: ComputedRef<readonly SkillSummary[]>;

  private readonly stateSync = inject(StateSyncClientService).use(SkillsStateSyncContract);
  private readonly rpc = inject(RpcClientService).use(SkillsRpcContract);

  constructor() {
    this.skills = computed(() => this.stateSync.skills.value ?? []);
  }

  expand(name: string, args?: string): Promise<string | null> {
    return this.rpc.expand({ name, args });
  }
}
