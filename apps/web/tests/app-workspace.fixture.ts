import { FsService, OsFsPath } from "@harness/fs";
import { UiGatewayService } from "@harness/gateway/ui";
import type { HarnessId } from "@harness/harness-identity/types";
import { StateSyncClientService } from "@harness/state-sync";
import { WebTransportConnection } from "@harness/transport-web/client";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import { UiWorkspaceService, WorkspaceStateSyncContract } from "@harness/ui-workspace";
import { effectScope, nextTick } from "vue";
import { appScope } from "./app-scope.ts";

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
  appScope().get(UiWorkspaceService).addRoot(rootPath);
}

export async function addRootWhenSynced(root: string): Promise<void> {
  const scope = appScope();
  const workspace = scope.get(UiWorkspaceService);
  const sessions = scope.get(UiSessionManagerService);
  const gateway = scope.getOptional(UiGatewayService);
  while (
    !workspace.synced.value ||
    !sessions.synced.value ||
    (gateway !== undefined && !gateway.defaultHarnessId.value)
  ) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  workspace.addRoot(toAppOsPathSync(root));
  await nextTick();
}

export function activeRoots(): string[] {
  return appScope()
    .get(UiWorkspaceService)
    .activeRoots.value.map((root) => root.path);
}

export async function removeRoots(roots: readonly string[]) {
  const scope = appScope();
  const workspace = scope.get(UiWorkspaceService);
  for (const root of roots) {
    const existing = workspace.activeRoots.value.find((entry) => entry.path === root);
    workspace.removeRoot(existing ?? (await resolveAppOsPath(root)));
  }
  const sync = effectScope();
  const { items } = sync.run(() => scope.get(StateSyncClientService).use(WorkspaceStateSyncContract))!;
  try {
    while (items.pendingCount) await new Promise((resolve) => setTimeout(resolve, 20));
  } finally {
    sync.stop();
  }
}
