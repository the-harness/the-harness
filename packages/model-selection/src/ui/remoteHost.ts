import { effectScope, onScopeDispose, ref, watch, type Ref } from "vue";
import { RemoteHostProvidersStateSyncContract } from "@harness/provider-manager/contract";
import type { StateSyncClientService } from "@harness/state-sync";

export function useRemoteHostRevision(stateSync: StateSyncClientService): {
  readonly revision: Ref<string>;
  ensure(): void;
} {
  const revision = ref("");
  const scope = effectScope(true);
  let attached = false;

  onScopeDispose(() => scope.stop());

  return {
    revision,
    ensure() {
      if (attached) return;
      attached = true;
      scope.run(() => {
        const rev = stateSync.use(RemoteHostProvidersStateSyncContract).revision;
        watch(
          () => rev.value,
          (value) => {
            revision.value = value ?? "";
          },
          { immediate: true },
        );
      });
    },
  };
}
