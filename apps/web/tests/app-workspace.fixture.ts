import { FsService, OsFsPath } from "@harness/fs";
import { UiGatewayService } from "@harness/gateway/ui";
import type { HarnessId } from "@harness/harness-identity/types";
import { StateSyncClientService } from "@harness/state-sync";
import { WebTransportConnection } from "@harness/transport-web/client";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import {
  UiWorkspaceManagerService,
  UiWorkspaceService,
  WorkspaceStateSyncContract,
} from "@harness/ui-workspace";
import { effectScope, nextTick, watch } from "vue";
import { appScope } from "./app-scope.ts";

function waitUntil(predicate: () => boolean): Promise<void> {
  if (predicate()) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const stop = watch(predicate, (ready) => {
      if (!ready) return;
      stop();
      resolve();
    });
  });
}

export function toAppOsPathSync(raw: string): OsFsPath {
  const gateway = appScope().getOptional(UiGatewayService);
  const harnessId = (gateway?.defaultHarnessId.value ??
    gateway?.harnesses.value[0]?.harnessId ??
    "local") as HarnessId;
  return OsFsPath.create({ harnessId, path: raw });
}

export async function resolveAppOsPath(raw: string): Promise<OsFsPath> {
  const scope = appScope();
  const gateway = scope.getOptional(UiGatewayService);
  const connection = scope.getOptional(WebTransportConnection);
  const fs = scope.getOptional(FsService);
  if (gateway) {
    void connection?.connect().catch(() => undefined);
    let connectTriggered = false;
    let lastReconnectPoke = Date.now();
    const deadline = Date.now() + 25_000;
    while (Date.now() < deadline) {
      if (connection?.status.value === "reconnecting" && Date.now() - lastReconnectPoke >= 500) {
        lastReconnectPoke = Date.now();
        void connection.reconnectNow().catch(() => undefined);
      }
      const id = gateway.defaultHarnessId.value;
      const meta = id ? gateway.harnesses.value.find((h) => h.harnessId === id) : undefined;
      if (id && meta?.kind === "local" && meta.status === "idle" && !connectTriggered) {
        connectTriggered = true;
        void gateway.connect(id).catch(() => undefined);
      }
      if (id && meta?.status === "connected") {
        const candidate = toAppOsPathSync(raw);
        if (!fs) return candidate;
        const caps = await fs.capabilities(candidate).catch(() => undefined);
        if (caps?.read) return candidate;
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
  return toAppOsPathSync(raw);
}

export async function addRoot(root: string): Promise<void> {
  const rootPath = await resolveAppOsPath(root);
  const manager = appScope().get(UiWorkspaceManagerService);
  const current = manager.currentWorkspace.value;
  if (current) manager.scope(current.id).get(UiWorkspaceService).addFolder(rootPath);
  else manager.openFolder(rootPath);
}

export async function addRootWhenSynced(root: string): Promise<void> {
  const scope = appScope();
  const workspace = scope.get(UiWorkspaceManagerService);
  const sessions = scope.get(UiSessionManagerService);
  const gateway = scope.getOptional(UiGatewayService);
  await waitUntil(
    () =>
      workspace.synced.value &&
      sessions.synced.value &&
      (gateway === undefined || Boolean(gateway.defaultHarnessId.value)),
  );
  const path = toAppOsPathSync(root);
  const current = workspace.currentWorkspace.value;
  if (current) workspace.scope(current.id).get(UiWorkspaceService).addFolder(path);
  else workspace.openFolder(path);
  await nextTick();
}

export function activeRoots(): string[] {
  return appScope()
    .get(UiWorkspaceManagerService)
    .activeRoots.value.map((root) => root.path);
}

export async function removeRoots(roots: readonly string[]) {
  const scope = appScope();
  const workspace = scope.get(UiWorkspaceManagerService);
  const current = workspace.currentWorkspace.value;
  const single = current ? workspace.scope(current.id).get(UiWorkspaceService) : undefined;
  for (const root of roots) {
    const existing = workspace.activeRoots.value.find((entry) => entry.path === root);
    single?.removeFolder(existing ?? (await resolveAppOsPath(root)));
  }
  const sync = effectScope();
  const { items } = sync.run(() => scope.get(StateSyncClientService).use(WorkspaceStateSyncContract))!;
  try {
    while (items.pendingCount) await new Promise((resolve) => setTimeout(resolve, 20));
  } finally {
    sync.stop();
  }
}
