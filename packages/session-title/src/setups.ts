import { defineSetup, inject, optionalInject } from "@harness/di";
import { RpcServerService } from "@harness/rpc";
import { SessionDigestStore } from "@harness/session-digest";
import { SessionManager } from "@harness/session-manager";
import { SessionTitleRpcContract } from "./contract.ts";
import { sessionTitleField, sessionTitleSourceField } from "./types.ts";

export const useSessionTitleRpcHandlers = defineSetup(() => {
  const manager = inject(SessionManager);
  const digestStore = optionalInject(SessionDigestStore);
  const { rename } = SessionTitleRpcContract.endpoints;

  inject(RpcServerService).useHandlers(SessionTitleRpcContract, {
    rename: (input) => {
      const { id, title } = rename.input.parse(input);
      const trimmed = title.trim();
      if (!trimmed || !manager.sessions.has(id) || !digestStore) return;
      const digest = digestStore.get(id);
      digest.set(sessionTitleField, trimmed);
      digest.set(sessionTitleSourceField, "custom");
    },
  });
});
