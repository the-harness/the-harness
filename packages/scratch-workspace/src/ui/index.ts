import { inject } from "@harness/di";
import { RpcClientService } from "@harness/rpc";
import { StateSyncClientService } from "@harness/state-sync";
import { UiStorageService } from "@harness/ui-storage";
import { UiWorkspaceService, WorkspaceStateSyncContract } from "@harness/ui-workspace";
import type { Workspace } from "@harness/workspace-catalog/types";
import { watch } from "reactivity";
import { z } from "zod";
import { ScratchWorkspaceRpcContract } from "../contract.ts";

export class UiScratchWorkspaceService {
  readonly #rpc = inject(RpcClientService).use(ScratchWorkspaceRpcContract);
  readonly #workspaceSync = inject(StateSyncClientService).use(WorkspaceStateSyncContract);
  readonly #workspaces = inject(UiWorkspaceService);
  readonly #local = inject(UiStorageService).use("core:scratch-workspace:local", {
    initialized: z.boolean().default(false),
  });

  constructor() {
    const stopSyncWatch = watch(
      () => this.#workspaceSync.items.synced,
      (synced) => {
        if (!synced) return;
        stopSyncWatch();
        if (!this.#local.initialized && this.#workspaces.workspaces.value.length === 0) {
          this.#local.initialized = true;
          void this.ensure()
            .then((scratch) => {
              if (this.#workspaces.workspaces.value.length <= 1) {
                this.#workspaces.activeWorkspaceId.value = scratch.id;
              }
            })
            .catch(() => {
              this.#local.initialized = false;
            });
        }
      },
      { immediate: true },
    );
  }

  ensure(): Promise<Workspace> {
    return this.#rpc.ensure();
  }
}
