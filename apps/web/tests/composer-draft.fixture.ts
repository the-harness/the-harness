import { UiSessionLauncherService } from "@harness/ui-session-launcher";
import { UiSessionsService } from "@harness/ui-sessions";
import { TransportClient } from "@harness/transport";
import { appScope } from "./app-scope.ts";

function sessions(): UiSessionsService {
  return appScope().get(UiSessionsService);
}

export function currentSessionId(): string {
  return sessions().current.value!.id;
}

export function selectSession(id: string): void {
  const service = sessions();
  const session = service.sessions.value.find((item) => item.id === id)!;
  service.hooks.open.run(session, () => {});
}

export function optimisticWindowMs(): number {
  return appScope().get(TransportClient).optimisticWindowMs.value;
}

export function focusComposer(): void {
  appScope().get(UiSessionLauncherService).focusComposer(currentSessionId());
}
