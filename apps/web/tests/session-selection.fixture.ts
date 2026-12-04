import { createDescriptor, createRootScope } from "@harness/di";
import { RpcClientService } from "@harness/rpc";
import {
  StateSyncClientService,
  SyncedArrayClient,
  type StateSyncClient,
  type StateSyncContract,
  type StateSyncEndpoints,
} from "@harness/state-sync";
import { Transport } from "@harness/transport";
import {
  SessionsStateSyncContract,
  UiSessionsService,
  type SessionSummary,
} from "@harness/ui-sessions";
import { UiStorageService } from "@harness/ui-storage";

const prefix = "fixture-session-selection";

class LocalTransport extends Transport {
  override async call(): Promise<void> {
    return undefined;
  }

  override async *stream(): AsyncIterable<string> {}
}

function summary(id: string, updatedAt: number): SessionSummary {
  return { id, workspaceId: "default", title: id, createdAt: updatedAt, updatedAt };
}

export function observeSessionSelection() {
  localStorage.setItem(`${prefix}:core:ui-sessions:local`, JSON.stringify({ activeId: "preferred" }));
  const scope = createRootScope();
  try {
    const catalog = scope.run(() => new SyncedArrayClient<SessionSummary>())!;
    class LocalSessions extends StateSyncClientService {
      override use<T extends StateSyncEndpoints>(contract: StateSyncContract<T>): StateSyncClient<T> {
        if (contract.namespace !== SessionsStateSyncContract.namespace) return super.use(contract);
        return { items: catalog } as unknown as StateSyncClient<T>;
      }
    }
    scope.provideAll([
      [Transport, LocalTransport],
      RpcClientService,
      [StateSyncClientService, LocalSessions],
      createDescriptor(UiStorageService, { prefix }),
      UiSessionsService,
    ]);
    const sessions = scope.get(UiSessionsService);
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
