import { defineSetup, inject, optionalInject } from "@harness/di";
import { SessionManager } from "@harness/session-manager";
import { SessionStorageHost } from "./index.ts";

export const useSessionStorageRemoveHook = defineSetup(() => {
  const host = inject(SessionStorageHost);
  optionalInject(SessionManager)?.hooks.remove.use((id, next) => {
    host.remove(id);
    next();
  });
});
