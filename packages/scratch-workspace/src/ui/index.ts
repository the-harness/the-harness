import { AllAccessCapabilities } from "@harness/access";
import { UiAccessService } from "@harness/access/ui";
import { inject, onServiceInit, optionalInject } from "@harness/di";
import { RpcClientService } from "@harness/rpc";
import { StateSyncClientService } from "@harness/state-sync";
import { UiStorageService } from "@harness/ui-storage";
import { UiWorkspaceManagerService, WorkspaceStateSyncContract } from "@harness/ui-workspace";
import type { Workspace } from "@harness/workspace-catalog/types";
import { watch } from "reactivity";
import { z } from "zod";
import { ScratchWorkspaceRpcContract } from "../contract.ts";

export class UiScratchWorkspaceService {
  private readonly rpc = inject(RpcClientService).use(ScratchWorkspaceRpcContract);
  private readonly workspaceSync = inject(StateSyncClientService).use(WorkspaceStateSyncContract);
  private readonly workspaces = inject(UiWorkspaceManagerService);
  private readonly local = inject(UiStorageService).use("core:scratch-workspace:local", {
    initialized: z.boolean().default(false),
  });
  private readonly access = optionalInject(UiAccessService);

  constructor() {
    onServiceInit(() => {
      let stopSyncWatch: (() => void) | undefined;
      stopSyncWatch = watch(
        () => this.workspaceSync.items.synced,
        (synced) => {
          if (!synced) return;
          stopSyncWatch?.();
          if (this.access && !this.access.can(AllAccessCapabilities.create())) return;
          if (!this.local.initialized && this.workspaces.workspaces.value.length === 0) {
            this.local.initialized = true;
            void this.ensure()
              .then((scratch) => {
                if (this.workspaces.workspaces.value.length <= 1) {
                  this.workspaces.activeWorkspaceId.value = scratch.id;
                }
              })
              .catch(() => {
                this.local.initialized = false;
              });
          }
        },
        { immediate: true },
      );
      if (this.workspaceSync.items.synced) stopSyncWatch();
    });
  }

  ensure(): Promise<Workspace> {
    return this.rpc.ensure();
  }
}
