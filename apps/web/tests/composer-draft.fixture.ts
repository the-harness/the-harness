import { brand } from "@harness/brand";
import type { SessionId } from "@harness/session-manager/types";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import { UiSessionLauncherService } from "@harness/ui-session-launcher";
import { TransportClient } from "@harness/transport";
import { appScope } from "./app-scope.ts";

function sessions(): UiSessionManagerService {
  return appScope().get(UiSessionManagerService);
}

export function currentSessionId(): SessionId {
  return sessions().current.value!.id;
}

export function selectSession(id: string): void {
  const service = sessions();
  service.hooks.open.run(brand<SessionId>(id), () => {});
}

export function optimisticWindowMs(): number {
  return appScope().get(TransportClient).optimisticWindowMs.value;
}

export function focusComposer(): void {
  appScope().get(UiSessionLauncherService).focusComposer(currentSessionId());
}
