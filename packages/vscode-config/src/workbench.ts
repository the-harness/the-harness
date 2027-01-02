import { UiConfigStoreService } from "@harness/config/ui";
import { defineSetup, inject, optionalInject } from "@harness/di";
import { FsService } from "@harness/fs";
import { UiGatewayService } from "@harness/gateway/ui";
import type { HarnessId } from "@harness/harness-identity/types";
import { UiEditorService } from "@harness/ui-editor";
import { UiWorkspaceManagerService } from "@harness/ui-workspace";
import { effectScope, onScopeDispose, watch, type EffectScope } from "reactivity";
import { VscodeConfigService } from "./index.ts";
import { useWorkspaceSettings } from "./workspace-settings.ts";

const WORKSPACE_SETTINGS_IDLE_TTL_MS = 3 * 60_000;

export const useVscodeConfigLayers = defineSetup(() => {
  const configStore = inject(UiConfigStoreService);
  const vscodeConfig = inject(VscodeConfigService);
  const workspace = optionalInject(UiWorkspaceManagerService);
  const editor = optionalInject(UiEditorService);
  const fs = optionalInject(FsService);
  const gateway = optionalInject(UiGatewayService);

  vscodeConfig.useUser(configStore.useBucket("vscode:ui"));

  if (gateway) {
    const storeForHarness = (harnessId: string) =>
      harnessId === gateway.defaultHarnessId.value
        ? configStore
        : gateway.scope(harnessId).get(UiConfigStoreService);

    const harnessScopes = new Map<string, EffectScope>();
    watch(
      () => {
        const ids: string[] = [];
        const defaultId = gateway.defaultHarnessId.value;
        if (defaultId) ids.push(defaultId);
        for (const item of gateway.harnesses.value) {
          if (item.harnessId !== defaultId && item.status === "connected") {
            ids.push(item.harnessId);
          }
        }
        return ids;
      },
      (harnessIds) => {
        const active = new Set(harnessIds);
        for (const [id, scope] of harnessScopes) {
          if (active.has(id)) continue;
          harnessScopes.delete(id);
          scope.stop();
        }
        for (const harnessId of harnessIds) {
          if (harnessScopes.has(harnessId)) continue;
          const scope = effectScope(true);
          scope.run(() => {
            vscodeConfig.useHarness(
              harnessId as HarnessId,
              storeForHarness(harnessId).useBucket("vscode:harness"),
            );
          });
          harnessScopes.set(harnessId, scope);
        }
      },
      { immediate: true },
    );
    onScopeDispose(() => {
      for (const scope of harnessScopes.values()) scope.stop();
      harnessScopes.clear();
    });
  }

  if (workspace && fs) {
    const workspaceScopes = new Map<string, EffectScope>();
    const idleTimers = new Map<string, ReturnType<typeof setTimeout>>();

    watch(
      () => workspace.activeRoots.value,
      (roots) => {
        const activeKeys = new Set(roots.map((root) => root.key));
        for (const [key, scope] of workspaceScopes) {
          if (activeKeys.has(key)) {
            const timer = idleTimers.get(key);
            if (timer !== undefined) {
              clearTimeout(timer);
              idleTimers.delete(key);
            }
            continue;
          }
          if (idleTimers.has(key)) continue;
          const timer = setTimeout(() => {
            idleTimers.delete(key);
            if (workspaceScopes.get(key) === scope) {
              workspaceScopes.delete(key);
              scope.stop();
            }
          }, WORKSPACE_SETTINGS_IDLE_TTL_MS);
          idleTimers.set(key, timer);
        }
        for (const root of roots) {
          if (workspaceScopes.has(root.key)) continue;
          const scope = effectScope(true);
          scope.run(() => {
            const settingsPath = root.join(".vscode", "settings.json");
            const settings = useWorkspaceSettings({
              root,
              readFile: async (path) => {
                try {
                  const result = await fs.read(path);
                  return new TextDecoder().decode(result.bytes);
                } catch {
                  return undefined;
                }
              },
              writeFile: async (path, content) => {
                await fs.mkdir(root.join(".vscode"), { recursive: true }).catch(() => {});
                await fs.write(path, new TextEncoder().encode(content), {
                  create: true,
                  overwrite: true,
                });
              },
              isDirty: editor ? (path) => editor.isDirty(path) : undefined,
              onFileChange: (listener) =>
                workspace.getRoot(root).onFileChange((event) => {
                  if (event.type === "reset" || event.type === "overflow") {
                    listener({ type: "change", path: settingsPath });
                    return;
                  }
                  listener({ type: event.type, path: event.path });
                }),
            });
            vscodeConfig.useWorkspace(root, settings);
          });
          workspaceScopes.set(root.key, scope);
        }
      },
      { immediate: true },
    );
    onScopeDispose(() => {
      for (const timer of idleTimers.values()) clearTimeout(timer);
      idleTimers.clear();
      for (const scope of workspaceScopes.values()) scope.stop();
      workspaceScopes.clear();
    });
  }
});
