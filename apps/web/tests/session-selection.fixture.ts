import { createDescriptor, Scope } from "@harness/di";
import { RpcClientService } from "@harness/rpc";
import {
  StateSyncClientService,
  SyncedArrayClient,
  type StateSyncClient,
  type StateSyncContract,
  type StateSyncEndpoints,
} from "@harness/state-sync";
import { TransportClient } from "@harness/transport";
import { sessionUpdatedAtField } from "@harness/session-digest/types";
import { sessionCreatedAtField, sessionWorkspaceIdField } from "@harness/session-digest/types";
import { sessionTitleField } from "@harness/session-title/types";
import { SessionDigestStateSyncContract, UiSessionDigestService } from "@harness/session-digest/ui";
import {
  SessionsStateSyncContract,
  UiSessionManagerService,
  type SessionInfo,
} from "@harness/session-manager/ui";
import { UiStorageService } from "@harness/ui-storage";

const prefix = "fixture-session-selection";

class LocalTransport extends TransportClient {
  override async call(): Promise<void> {
    return undefined;
  }

  override async *stream(): AsyncIterable<string> {}
}

function summary(id: string, _updatedAt: number): SessionInfo {
  return { id };
}

function digestFields(id: string, updatedAt: number): Record<string, unknown> {
  return {
    [sessionWorkspaceIdField.name]: "default",
    [sessionTitleField.name]: id,
    [sessionCreatedAtField.name]: updatedAt,
    [sessionUpdatedAtField.name]: updatedAt,
  };
}

export function observeSessionSelection() {
  localStorage.setItem(`${prefix}:core:ui-sessions:local`, JSON.stringify({ activeId: "preferred" }));
  const scope = Scope.createRoot();
  try {
    const catalog = scope.run(() => new SyncedArrayClient<SessionInfo>())!;
    const digests = new Map<string, Record<string, unknown>>([
      ["fallback", digestFields("fallback", 10)],
      ["newest", digestFields("newest", 20)],
    ]);
    class LocalSessions extends StateSyncClientService {
      override use<T extends StateSyncEndpoints>(contract: StateSyncContract<T>): StateSyncClient<T> {
        if (contract.namespace === SessionDigestStateSyncContract.namespace) {
          return { digests: { synced: true, items: digests } } as unknown as StateSyncClient<T>;
        }
        if (contract.namespace !== SessionsStateSyncContract.namespace) return super.use(contract);
        return { items: catalog } as unknown as StateSyncClient<T>;
      }
    }
    scope.provideAll([
      [TransportClient, LocalTransport],
      RpcClientService,
      [StateSyncClientService, LocalSessions],
      createDescriptor(UiStorageService, { prefix }),
      UiSessionManagerService,
      UiSessionDigestService,
    ]);
    const sessions = scope.get(UiSessionManagerService);
    const selection = () => ({
      activeId: sessions.activeId.value,
      currentId: sessions.current.value?.id ?? null,
    });

    const beforeSnapshot = selection();
    catalog.reset({ rev: 1, items: [summary("preferred", 2), summary("fallback", 1)] });
    const afterSnapshot = selection();
    catalog.receive({ rev: 2, ops: [{ type: "remove", id: "preferred" }] });
    const afterRemoteDeletion = selection();
    catalog.reset({ rev: 3, items: [] });
    const afterEmptySnapshot = selection();
    return { beforeSnapshot, afterSnapshot, afterRemoteDeletion, afterEmptySnapshot };
  } finally {
    scope.dispose();
    localStorage.removeItem(`${prefix}:core:ui-sessions:local`);
  }
}
