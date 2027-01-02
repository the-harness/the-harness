import { defineSetup, inject, optionalInject } from "@harness/di";
import { UiGatewayService } from "@harness/gateway/ui";
import { UiWorkspaceManagerService } from "@harness/ui-workspace";
import { effectScope, onScopeDispose, watch, type EffectScope } from "reactivity";
import { UiConfigService, UiConfigStoreService } from "./ui/index.ts";

export const useConfigLayers = defineSetup(() => {
  const configStore = inject(UiConfigStoreService);
  const uiConfig = inject(UiConfigService);
  const workspace = optionalInject(UiWorkspaceManagerService);
  const gateway = optionalInject(UiGatewayService);

  uiConfig.useLayer("user", configStore.useBucket("ui"));

  if (workspace) {
    let activeWorkspaceScope: EffectScope | undefined;
    watch(
      () => workspace.activeWorkspaceId.value,
      (workspaceId) => {
        activeWorkspaceScope?.stop();
        activeWorkspaceScope = undefined;
        if (!workspaceId) return;
        const scope = effectScope(true);
        scope.run(() => {
          uiConfig.useLayer("workspace", configStore.useBucket(`workspace:${workspaceId}`));
        });
        activeWorkspaceScope = scope;
      },
      { immediate: true },
    );
    onScopeDispose(() => {
      activeWorkspaceScope?.stop();
      activeWorkspaceScope = undefined;
    });
  }

  if (gateway) {
    const storeForHarness = (harnessId: string) =>
      harnessId === gateway.defaultHarnessId.value
        ? configStore
        : gateway.scope(harnessId).get(UiConfigStoreService);

    let activeHarnessScope: EffectScope | undefined;
    watch(
      () => {
        const activeHarnessId =
          workspace?.activeRoots.value[0]?.harnessId ?? gateway.defaultHarnessId.value;
        if (!activeHarnessId) return undefined;
        if (activeHarnessId === gateway.defaultHarnessId.value) return activeHarnessId;
        const remote = gateway.harnesses.value.find(
          (item) => item.harnessId === activeHarnessId && item.status === "connected",
        );
        return remote ? activeHarnessId : undefined;
      },
      (harnessId) => {
        activeHarnessScope?.stop();
        activeHarnessScope = undefined;
        if (!harnessId) return;
        const scope = effectScope(true);
        scope.run(() => {
          uiConfig.useLayer("harness", storeForHarness(harnessId).useBucket("harness"));
        });
        activeHarnessScope = scope;
      },
      { immediate: true },
    );
    onScopeDispose(() => {
      activeHarnessScope?.stop();
      activeHarnessScope = undefined;
    });
  }
});
